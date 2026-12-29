import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { JSDOM } from 'jsdom';
import { fixture, portsFn, AGENTS } from './helpers/graph-view-fixture.mjs';
import { portsFnFor } from '../src/shared/graph/ports.mjs';
import { KINDS } from '../src/shared/graph/constants.mjs';
import { validateGraph } from '../src/shared/graph/validate.mjs';
import { loadAgentRegistry } from '../src/core/agent-registry.mjs';
import { loadScriptRegistry } from '../src/core/script-registry.mjs';
import * as builtin from '../src/core/graph/builtin-workflows.mjs';
import { SHIPPED_SEEDS } from '../src/core/graph/shipped-seeds.mjs';
import { SEED_TEMPLATES } from '../src/core/graph/seed-templates.mjs';

const composerPath = new URL('../ui/public/graph/composer.mjs', import.meta.url).href;

const RECT = { left: 0, top: 0, width: 1280, height: 560 };

const IDS = ['gv-canvas', 'gv-chip', 'gv-name', 'gv-errors', 'gv-autolayout', 'gv-save', 'gv-ins-body', 'gv-dialog-host'];

export function shell() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost:4317/' });
  const doc = dom.window.document;
  const el = {};
  for (const id of IDS) {
    const tag = id === 'gv-name' ? 'input' : (/^gv-(save|autolayout|errors)$/.test(id) ? 'button' : 'div');
    const n = doc.createElement(tag);
    n.id = id;
    doc.body.appendChild(n);
  }
  doc.getElementById('gv-canvas').append(doc.getElementById('gv-chip'));
  for (const id of IDS) el[id.replace(/^gv-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = doc.getElementById(id);
  const q = [];
  return {
    dom, win: dom.window, doc, el,
    hostEls: {
      canvas: el.canvas, chip: el.chip, name: el.name, errors: el.errors,
      autoBtn: el.autolayout, saveBtn: el.save, insBody: el.insBody, dialogHost: el.dialogHost,
    },
    raf: (fn) => { q.push(fn); return q.length; },
    flush: () => { const l = q.splice(0, q.length); for (const fn of l) fn(); return l.length; },
    frames: () => q.length,
  };
}

export const API = {
  agents: async () => Object.values(AGENTS),
  agentsAll: async () => Object.values(AGENTS),
  config: async () => ({ models: [{ id: 'sonnet', label: 'Sonnet' }], efforts: ['low', 'high'] }),
  listWorkflows: async () => [],
  listArchived: async () => [],
  readWorkflow: async () => null,
  saveWorkflow: async () => ({ ok: true, workflow: { id: 'wf_x' } }),
  deleteWorkflow: async () => ({ ok: true }),
};

export async function open(overrides = {}) {
  const s = shell();
  const { createComposer } = await import(composerPath);
  const c = createComposer(s.hostEls, {
    doc: s.doc, api: { ...API, ...(overrides.api || {}) }, raf: s.raf,
    viewport: () => ({ ...RECT }), storage: overrides.storage || null, portsFn: overrides.portsFn || portsFn,
    highlight: overrides.highlight || null, allLevels: overrides.allLevels === true, lintDelayMs: overrides.lintDelayMs,
  });
  c.mount();
  c.loadTemplate(overrides.template === undefined ? fixture() : overrides.template);
  return { ...s, c };
}

test('leaving a changed workflow asks first; a no or a broken dialog keeps the canvas, the undo steps and the unsaved mark', async () => {
  await checkRows([
    { name: 'a refused confirmDiscard leaves the canvas, the undo ring and the dirty flag untouched', run: async () => {
      const s = await open();
      let asked = 0;
      s.c.hooks.confirmDiscard = async () => { asked += 1; return false; };
      s.c.spawn({ key: 'planner' });
      const nodes = s.c.template().nodes.length;
      const depth = s.c.undoDepth();
      assert.equal(s.c.isDirty(), true, 'precondition: dirty');
      assert.ok(depth > 0, 'precondition: undo has the spawn');
      void s.c.newCanvas();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(asked, 1, 'New canvas asked');
      assert.equal(s.c.template().nodes.length, nodes, 'canvas untouched');
      assert.equal(s.c.undoDepth(), depth, 'undo ring untouched');
      assert.equal(s.c.isDirty(), true, 'still dirty');
      assert.equal(await s.c.openTemplate({ id: 'wf_x', name: 'X', version: 2, nodes: [], wires: [] }), null,
        'Open refused returns null');
      assert.equal(asked, 2, 'Open asked too');
      assert.equal(s.c.template().nodes.length, nodes, 'canvas still untouched');
      assert.equal(s.c.undoDepth(), depth);
    } },
    { name: 'an accepted confirmDiscard proceeds; a clean canvas never asks; no hook proceeds', run: async () => {
      const s = await open();
      let asked = 0;
      s.c.hooks.confirmDiscard = async () => { asked += 1; return true; };
      void s.c.newCanvas();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(asked, 0, 'a CLEAN canvas is never guarded');
      s.c.spawn({ key: 'planner' });
      assert.equal(s.c.isDirty(), true);
      void s.c.newCanvas();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(asked, 1);
      assert.equal(s.c.template().nodes.length, 2, 'back to the bare Task/End canvas');
      assert.equal(s.c.undoDepth(), 0);
      assert.equal(s.c.isDirty(), false);
      const s2 = await open();
      s2.c.spawn({ key: 'planner' });
      assert.equal(s2.c.isDirty(), true);
      void s2.c.newCanvas();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(s2.c.template().nodes.length, 2, 'no hook installed => New canvas proceeds');
    } },
    { name: 'a confirmDiscard that throws is treated as "no" — the work survives', run: async () => {
      const s = await open();
      s.c.hooks.confirmDiscard = async () => { throw new Error('modal blew up'); };
      s.c.spawn({ key: 'planner' });
      const nodes = s.c.template().nodes.length;
      void s.c.newCanvas();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(s.c.template().nodes.length, nodes, 'a broken hook never costs the user the canvas');
    } },
  ]);
});

const AGENT_METAS = loadAgentRegistry();
const SCRIPT_METAS = loadScriptRegistry();
const realPorts = portsFnFor(AGENT_METAS, SCRIPT_METAS);
const SHIPPED = [...Object.values(builtin).filter((x) => Array.isArray(x?.nodes)), ...SHIPPED_SEEDS.map((s) => s.graph), ...SEED_TEMPLATES];
const LISTED = [builtin.DEFAULT_WORKFLOW_ID, builtin.LEAN_WORKFLOW_ID, builtin.GRAPH_HINDSIGHT_WORKFLOW.id];

function everySetting() {
  const tpl = structuredClone(builtin.GRAPH_DEFAULT_WORKFLOW);
  const config = (id, more) => Object.assign(tpl.nodes.find((n) => n.id === id).config, more);
  config('n_plan', { model: 'gpt-5.5', engine: 'codex', effort: 'high', fanOut: true, askQuestions: false, subagentModel: 'sonnet', session: 's_00000001', permissions: { mode: 'ask' } });
  config('n_refine', { session: 's_00000001', timeLimitMinutes: 90, idleLimitMinutes: 5 });
  config('n_impl', { awaitAll: true, fromTheFuture: { keep: [1, { deep: true }] } });
  const ports = { inputs: [{ id: 'notes', type: 'md', required: false }], outputs: [{ id: 'log', type: 'md', when: 'always', filename: 'x-{cycle}.md' }] };
  tpl.nodes.push({ id: 'n_sh', kind: 'script', key: 'shell', x: 600, y: 500, config: { params: { command: 'npm test' }, timeoutMs: 60_000, paramsPort: false, ports } },
    { id: 'n_and', kind: 'and', x: 900, y: 500, config: { arity: 3 } }, { id: 'n_or', kind: 'or', x: 1200, y: 500, config: { arity: 2 } }, { id: 'n_join', kind: 'combine', x: 1500, y: 500, config: { arity: 2 } });
  tpl.wires.push({ id: 'w20', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_sh', port: 'notes' }, config: { fromTheFuture: 1 } });
  for (const [gate, arity] of [['n_and', 3], ['n_or', 2], ['n_join', 2]]) {
    for (let i = 1; i <= arity; i += 1) tpl.wires.push({ id: `w4${tpl.wires.length}`, from: { node: 'n_plan', port: 'plan' }, to: { node: gate, port: `in${i}` } });
  }
  assert.deepEqual(new Set(tpl.nodes.map((n) => n.kind)), new Set(KINDS), 'every kind of card is drawn');
  return { ...tpl, id: 'wf_mine', name: 'Mine', codeGraph: false, canvas: { x: 5, y: 6, zoom: 0.5 }, sessions: { s_00000001: { label: 'Think', mode: 'shared' } } };
}

test('a workflow that is opened and saved again is the same workflow, and what is drawn is what is saved', async () => {
  const posts = [];
  const s = await open({ portsFn: realPorts, allLevels: true, api: { saveWorkflow: async (b) => { posts.push(structuredClone(b)); return { ok: true, workflow: { id: b.id || 'wf_copy' } }; } } });
  s.c.setAgents(AGENT_METAS);
  s.c.setScripts(SCRIPT_METAS);
  s.c.setModels({ models: [{ id: 'gpt-5.5', label: 'GPT-5.5', engine: 'codex', efforts: ['low'] }], efforts: ['low'] });
  const save = async () => {
    s.c.openSaveDialog().querySelector('.sd-confirm').click();
    await new Promise((r) => setTimeout(r, 0));
    return posts.at(-1);
  };
  const graph = ({ domain, nodes, wires, sessions, codeGraph }) => ({ domain, nodes, wires, sessions, codeGraph });
  await checkRows([...SHIPPED, everySetting()].map((tpl) => ({ name: tpl.id, run: async () => {
    s.c.loadTemplate(structuredClone(tpl));
    const sent = await save();
    assert.deepEqual(graph(sent), graph(JSON.parse(JSON.stringify(tpl))));
    if (LISTED.includes(tpl.id)) assert.equal(sent.id, undefined, 'a workflow of Worca is saved as a copy');
    if (tpl.id === 'wf_mine') assert.equal(sent.id, tpl.id);
  } })));
  await s.c.openCopy(everySetting());
  const { id, name } = await save();
  assert.deepEqual({ id, name }, { id: undefined, name: 'Mine copy' }, 'a copy is saved beside the workflow it was made from');

  s.c.loadTemplate(everySetting());
  const sh = s.c.spawn({ kind: 'script', key: 'shell' });
  const wired = s.c.applyOps([{ op: 'connect', id: 'w30', from: { node: 'n_plan', port: 'plan' }, to: { node: sh.id, port: 'in' } }]);
  assert.ok(wired.ok, wired.error);
  const set = (id, field, value, engine) => {
    s.c.select({ kind: 'node', id });
    const node = s.el.insBody.querySelector(`[data-field="${field}"]`);
    node.value = value;
    if (engine) node.dataset.engine = engine;
    node.dispatchEvent(new s.win.Event('change', { bubbles: true }));
  };
  set(sh.id, 'port:inputs:0:id', 'brief');
  set('n_impl', 'model', 'gpt-5.5', 'codex');
  set('n_impl', 'timeLimitMinutes', '7');
  s.c.undo();
  const sent = await save();
  const config = (id) => sent.nodes.find((n) => n.id === id).config;
  assert.deepEqual(sent.wires.find((w) => w.id === 'w30').to, { node: sh.id, port: 'brief' });
  assert.deepEqual(config('n_impl'), { awaitAll: true, fromTheFuture: { keep: [1, { deep: true }] }, model: 'gpt-5.5', engine: 'codex' });
  assert.deepEqual(validateGraph(sent, realPorts).errors.filter((e) => !e.incomplete).map((e) => `${e.code} ${e.message}`), []);
  assert.deepEqual(sent.wires.filter((w) => !s.c.view.wireRoute(w.id)), [], 'every wire that is saved is drawn');
  assert.deepEqual(graph(sent), graph(s.c.serialize()));
  s.c.loadTemplate(structuredClone(sent));
  assert.deepEqual(graph(s.c.serialize()), graph(sent));
});
