// ui/public/results-view.mjs
// The memory rows of a run page and a workflow's name in a list, as plain data. ESM so both the browser (the run pages, New run)
// and node:test can import them. No DOM here: keep it unit-testable.
import { isObj } from '../../src/shared/is.mjs';

/** Workflow-picker label (§9.3 badge, §6.5 disabled flag). enabledPluginNames =
 *  names of ENABLED installed plugins (from GET /api/plugins client-side); null
 *  = plugin list not known yet — show the plugin badge but skip the disabled flag. */
export function workflowPickerLabel(wf, enabledPluginNames = []) {
  const origin = String(wf?.origin || '');
  if (!origin.startsWith('plugin:')) return wf?.name || '';
  const plugin = origin.slice('plugin:'.length);
  const disabled = Array.isArray(enabledPluginNames) && !enabledPluginNames.includes(plugin);
  return `${wf.name} [plugin: ${plugin}${disabled ? ', disabled' : ''}]`;
}

/**
 * Rows for the History Overview "Memory changes" block (agent-memory-design.md §6).
 * Pure: `memory` is results.json.memory / the detail's `memory` ({ changes }).
 * One row per change entry that carries at least one file; chips in the order
 * added, modified, deleted, rejected, failed; a rejected or failed chip's `title` is the reason.
 * Each chip also carries the ref it was built from — `scope` (mount-relative:
 * `global` | `project` | `projects/<key>`) and `name` — so History can link to
 * the file in its Memory view (B6).
 */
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
      // A write that never reached the mount (a refused tool call): nothing in the store to open.
      ...(c.failed || []).map((r) => ({ kind: 'fail', text: `⊘ ${file(r)}`, title: String(r.reason || ''), scope: r.scope, name: r.name })),
      // #943: a sandbox run's (or an earlier run's) notes wait for approval (Memory › Waiting for approval); nothing in the
      // store yet. A local run writes its notes itself, so it shows the + ~ − chips above.
      ...(c.proposed || []).map((r) => ({ kind: 'prop', text: `? ${file(r)}`, title: r.kind === 'delete' ? 'proposed removal, waiting for approval' : 'proposed, waiting for approval', scope: r.scope, name: r.name })),
    ];
    if (chips.length) rows.push({ node: c.agentKey || c.nodeId || 'run', chips });
  }
  return rows;
}

// ── The run page's Memory tab (run page restyle 11, C8) ─────────────────────────────────────────────────────────

const MEMORY_KINDS = ['added', 'modified', 'deleted', 'rejected', 'failed', 'proposed'];
const textOf = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
/** A ref as memoryChangesRows reads it, every field a string: the ledger comes from an agent-writable memory.json. */
const cleanRef = (r) => ({ scope: textOf(r.scope), name: textOf(r.name), reason: textOf(r.reason), kind: textOf(r.kind) });
/** `'#' + route(scopeKey, name)`, or '' when the route cannot build it: memoryRoute's encodeURIComponent throws on a
 *  lone surrogate, which a forged memory.json can put in a name ("\ud800"), and a throw here would stop every repaint. */
const linkOf = (route, scopeKey, name) => {
  try { return `#${route(scopeKey, name)}`; } catch { return ''; }
};
/** Per chip kind: the row's quiet word, whether it reads red, whether it counts as a change, and what it opens. */
const NOTE_KIND = {
  add: { state: '', bad: false, counts: true, opens: 'note' },
  mod: { state: 'updated', bad: false, counts: true, opens: 'note' },
  del: { state: 'removed', bad: false, counts: true, opens: '' },
  rej: { state: 'refused', bad: true, counts: false, opens: 'note' },
  fail: { state: 'failed', bad: true, counts: false, opens: '' },
  prop: { state: 'waiting for approval', bad: false, counts: true, opens: 'scope' },
};

/**
 * One row per note per execution for the Memory tab: `{ kind, key, path, agent, state, bad, title, href }`. Entries in
 * ledger order; inside one, added, modified, deleted, rejected, failed, proposed (memoryChangesRows' chips, so one
 * wording serves both). `key` is `<ledger index> <kind> <path>`: the ledger is append-only, so it is stable and unique
 * where `executionId` is not. `href` comes from `route` (memory-view.mjs memoryRoute, passed in: this module imports
 * nothing): `global` under Settings, `project` on the run's project (`storeKey`; none, no link), any other scope as it
 * is, an empty scope never. Total over any shape: it runs on every state frame, over an agent-writable ledger.
 */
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

/** The rows that count as a change: the Memory tab's count and its condition (a refused or failed write alone is none). */
export function memoryChanged(rows) {
  return rows.filter((r) => NOTE_KIND[r.kind]?.counts).length;
}

/** The Memory card's count line: "N note(s) written by this run · N removed · N refused · N failed · N waiting for
 *  approval", each part only above 0; '' for no rows. */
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
