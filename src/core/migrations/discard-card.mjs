import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { worcaHome } from '../home.mjs';
import { parseJsonOr, readJsonFileSync } from '../json-file.mjs';
import { workflowFingerprint } from '../workflow-fingerprint.mjs';
import { normalizeAgentMeta } from '../../shared/graph/agent-meta.mjs';
import { normalizeScriptMeta } from '../../shared/graph/script-meta.mjs';
import { findPort, portsFnFor, portsOf } from '../../shared/graph/ports.mjs';
import { validateGraph } from '../../shared/graph/validate.mjs';

const CARD = 'n_discard';
const STEP_X = 280;

const SHIPPED_WITHOUT_CARD = Object.freeze({
  wf_full: '143a080db2fbea30',
  'wf_no-clarify': '871cc23552f5674b',
  'wf_provided-plan': '2f6289cc39659fdc',
  'wf_full-no-decompose': '5e3728177414e9fd',
  'wf_quick-fix': 'd84efefae1302802',
  'wf_clarify-implement': '0bbaf9fec0f06a36',
  'wf_clarify-quick-fix': '6f533ecdf2d90cf3',
  wf_build_plan: '32dbeb47ccc61374',
  wf_auto_issue_fix: '45027d259c926784',
  wf_auto_approved_fix: 'f29d9c1a5dd4f9e1',
});

const PACKAGE = fileURLToPath(new URL('../../../', import.meta.url));
const namesIn = (dir) => { try { return readdirSync(dir); } catch { return []; } };

function sidecars(kind, normalize) {
  const plugins = join(worcaHome(), 'plugins');
  const byKey = {};
  for (const dir of [join(PACKAGE, kind), join(worcaHome(), kind), ...namesIn(plugins).map((name) => join(plugins, name, 'current', kind))]) {
    for (const file of namesIn(dir).filter((f) => f.endsWith('.meta.json'))) {
      const { meta, errors } = normalize(readJsonFileSync(join(dir, file), null));
      if (!errors.length) byKey[meta.key] ??= meta;
    }
  }
  return byKey;
}

function withCard(graph, portsFn) {
  const ends = graph.nodes.filter((n) => n.kind === 'end');
  const last = graph.wires.filter((w) => w.to.node === ends[0]?.id);
  if (ends.length !== 1 || last.length !== 1) return null;
  const [end] = ends;
  const { from } = last[0];
  const source = portsOf(portsFn, graph.nodes.find((n) => n.id === from.node));
  if (findPort(source, from.port, 'out')?.when === 'blocking') return null;
  const card = { id: CARD, kind: 'script', key: 'discardTests', x: end.x, y: end.y, config: {} };
  const next = {
    ...graph,
    nodes: graph.nodes.flatMap((n) => (n === end ? [card, { ...end, x: end.x + STEP_X }] : [n])),
    wires: [...graph.wires.map((w) => (w === last[0] ? { ...w, to: { node: CARD, port: 'done' } } : w)),
      { id: 'w_discard', from: { node: CARD, port: 'pass' }, to: { node: end.id, port: 'result' } }],
  };
  return validateGraph({ ...next, version: 2 }, portsFn).ok ? next : null;
}

export function addDiscardCards(db) {
  try {
    const rows = db.prepare(`SELECT id, graph, origin = 'auto' AND created_at = updated_at AS made FROM workflows w
      WHERE version = 2 AND archived_at IS NULL AND live_version_no IS NULL
        AND NOT EXISTS (SELECT 1 FROM workflow_revisions r WHERE r.workflow_id = w.id AND r.version_no IS NOT NULL)`).all();
    const update = db.prepare('UPDATE workflows SET graph = ? WHERE id = ?');
    let portsFn = null;
    for (const row of rows) {
      try {
        const graph = parseJsonOr(row.graph, null);
        const has = (key) => graph.nodes.some((n) => n.key === key);
        const shipped = () => workflowFingerprint(graph) === SHIPPED_WITHOUT_CARD[row.id] && !graph.sessions && graph.codeGraph !== false;
        if (!has('implementer') || has('discardTests') || !(row.made || shipped())) continue;
        portsFn ??= portsFnFor(sidecars('agents', normalizeAgentMeta), sidecars('scripts', normalizeScriptMeta));
        const next = withCard(graph, portsFn);
        if (next) update.run(JSON.stringify(next), row.id);
      } catch {}
    }
  } catch {}
}
