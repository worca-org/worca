import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { renderAutoProposal, proposalLoops, proposalBands, fingerprintLine, AUTO_PROPOSAL_ORDER_QPANEL } from '../ui/public/auto-proposal.mjs';
import { proposalFor, WEB_TASK } from './helpers/auto-proposal-fixture.mjs';
import { wellTemplate, readingOrder } from '../ui/public/graph/proposal-host.mjs';
import { manifestPortsFn, manifestTemplate } from '../src/shared/graph/manifest.mjs';

const doc = new JSDOM('<!doctype html><body></body>').window.document;
const xy = (el) => { const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(el.style.transform); return { x: Number(m[1]), y: Number(m[2]) }; };

test('proposal body: card order, the canvas well\'s reading order agrees with p.order, the bands and the aria label', () => {
  const p = proposalFor();
  const h = renderAutoProposal(p, { doc });
  assert.deepEqual([...h.el.children].map((c) => c.className.split(' ')[0]), ['ask-wfcard-namewrap', 'ask-wfcard-reason', 'ask-wfcard-signals', 'ask-wfcard-fp', 'ask-wfcard-graph', 'ask-wfcard-loops', 'ask-wfcard-match', 'ask-wfcard-meta']);
  assert.ok(h.parts.graph.querySelector('.gv-stage.gv-monitor') && !h.parts.graph.querySelector('.gv-flow'));
  assert.equal(h.parts.graph.getAttribute('role'), 'group');
  assert.equal(h.order[0], p.manifest.graph.nodes.find((n) => n.kind === 'task').id, 'Task first');
  assert.deepEqual(h.order.filter((id) => p.nodes[id]), p.order, 'the reading order and the tunables table (p.order) agree');
  assert.ok(h.order.includes(p.manifest.graph.nodes.find((n) => n.kind === 'end').id), 'End placed');
  assert.equal(h.parts.graph.querySelectorAll('.nband').length, p.order.length, 'one band per agent');
  assert.ok([...h.parts.graph.querySelectorAll('.bchip.model')].some((c) => c.textContent === 'Sonnet 5'));
  assert.ok([...h.parts.graph.querySelectorAll('.wbadge .wmax')].every((b) => /^≤\d+$/.test(b.textContent)));
  const aria = h.parts.graph.getAttribute('aria-label');
  assert.match(aria, /^Workflow graph: Task → /);
  assert.ok(aria.includes('OR') && aria.includes('End'), 'every card, the valve included');
  h.destroy();
});

test('chips, fingerprint, loops (through the OR valve), match line, meta; name editing updates the match line', () => {
  const p = proposalFor();
  const h = renderAutoProposal(p, { doc, order: AUTO_PROPOSAL_ORDER_QPANEL, rounds: 2, costUsd: 0.04 });
  assert.deepEqual([...h.el.children].map((c) => c.className.split(' ')[0]).slice(0, 4), ['ask-wfcard-reason', 'ask-wfcard-signals', 'ask-wfcard-fp', 'ask-wfcard-namewrap'], 'the question-panel order puts the name after the fingerprint');
  assert.deepEqual([...h.parts.signals.children].map((c) => c.textContent), ['prompt', 'medium', 'web UI']);
  assert.equal(h.parts.fp.textContent, 'fingerprintweb-ui likely (react); tests: jsdom');
  const loops = proposalLoops(p.manifest);
  assert.ok(loops.length >= 2);
  assert.ok(loops.every((l) => p.manifest.graph.nodes.find((n) => n.id === l.to).kind === 'agent'), 'loop targets resolve through the valve to an agent');
  assert.equal(h.parts.loops.children.length, loops.length);
  assert.match(h.parts.match.textContent, /No saved workflow has this shape\. It will be saved as "/);
  assert.match(h.parts.meta.textContent, /^classifier ≈ \$0\.04 · \d+ agents · \d+ loops · 2 rounds$/);
  h.parts.name.querySelector('.ask-wfcard-edit').click();
  const field = h.parts.name.querySelector('.ask-wfcard-field');
  assert.equal(h.parts.name.querySelector('.ask-wfcard-nameedit').hidden, false);
  field.value = 'Theme switch'; field.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Enter' }));
  assert.equal(h.getName(), 'Theme switch');
  assert.match(h.parts.match.textContent, /"Theme switch"/);
  h.parts.name.querySelector('.ask-wfcard-edit').click(); field.value = 'zzz'; field.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(h.getName(), 'Theme switch', 'Esc reverts');
  h.setNodeTunables(p.order[1], { model: 'claude-opus-5-5', effort: 'max', askQuestions: true });
  const band = h.graph.nodeEl(p.order[1]).querySelector('.nband');
  assert.deepEqual([...band.querySelectorAll('.bchip')].map((c) => c.textContent).slice(0, 3), ['Opus 5.5', 'max', 'asks']);
  h.destroy();
});

test('a matched proposal reads "Same as your saved workflow"; an empty graph mounts nothing; helpers are pure', () => {
  const p = proposalFor(WEB_TASK, { match: { id: 'wf_x', name: 'Web feature' } });
  const h = renderAutoProposal(p, { doc });
  assert.ok(h.parts.match.classList.contains('is-hit')); assert.match(h.parts.match.textContent, /Same as your saved workflow "Web feature"/);
  h.destroy();
  const empty = renderAutoProposal({ round: 1, name: 'x', manifest: { graph: { nodes: [], wires: [] } }, nodes: {}, order: [] }, { doc });
  assert.equal(empty.graph, null);
  assert.equal(empty.well, null);
  assert.doesNotThrow(() => empty.relayout());
  assert.equal(fingerprintLine({ signals: ['fingerprint: node 22 · npm'], fingerprint: 'top-level: a' }), 'node 22 · npm');
  assert.equal(fingerprintLine({ fingerprint: 'top-level: a' }), 'top-level: a');
  assert.equal(fingerprintLine({}), '');
  assert.deepEqual(proposalBands({ models: [{ id: 'm', label: 'M' }], nodes: { n: { model: '', effort: '', askQuestions: false } }, manifest: { graph: { nodes: [], wires: [] } } }), { n: { model: '', effort: '', flags: [] } });
});

test('workspace proposal: target chip first with member names, "per project" band flag on locked nodes, workspace header as fingerprint', () => {
  const empty = { graph: { nodes: [], wires: [] } };
  const ws = renderAutoProposal({ round: 1, name: 'x', target: 'workspace', members: ['Alpha', 'Beta'], taskKind: 'prompt', manifest: empty, nodes: {}, order: [] }, { doc });
  const first = ws.parts.signals.children[0];
  assert.equal(first.className, 'ask-wfcard-sig target');
  assert.equal(first.textContent, 'workspace · 2 projects');
  assert.equal(first.title, 'Alpha, Beta');
  assert.equal(ws.parts.signals.children[1].textContent, 'prompt');
  ws.destroy();
  for (const target of ['project', undefined]) {
    const pr = renderAutoProposal({ round: 1, name: 'x', target, members: ['Alpha'], taskKind: 'prompt', manifest: empty, nodes: {}, order: [] }, { doc });
    assert.equal(pr.parts.signals.querySelector('.target'), null, `no target chip for target=${target}`);
    pr.destroy();
  }
  const bands = proposalBands({ nodes: { a: { model: '', effort: '', fanOutLocked: true, runKey: 'a' }, b: { model: '', effort: '' } }, manifest: empty });
  assert.deepEqual(bands.a.flags, [{ text: 'per project', cls: 'fan', title: 'Runs per project on a workspace' }]);
  assert.deepEqual(bands.b.flags, []);
  const fingerprint = 'workspace: Team — 2 projects\ndescription: shared\n## A (a)\nhints: x\n## B (b)\nhints: y';
  assert.equal(fingerprintLine({ target: 'workspace', fingerprint }), 'workspace: Team — 2 projects');
  assert.equal(fingerprintLine({ target: 'workspace', signals: ['fingerprint: ws sig'], fingerprint }), 'ws sig', 'a fingerprint: signal still wins');
  assert.equal(fingerprintLine({ target: 'project', fingerprint: 'top-level: a\nhints: web-ui' }), 'web-ui');
});

test('canvas (the chat cards): a pannable well at the template\'s x/y (Auto: restacked for its chips), chips still repaint in place, relayout never moves a card, Expand reaches the host; chips off is the canvas card verbatim', () => {
  const p = proposalFor();
  const opened = [];
  const h = renderAutoProposal(p, { doc, pick: true, onExpand: () => opened.push(1) });
  const g = h.parts.graph;
  assert.ok(g.classList.contains('ask-wfcard-graph') && g.classList.contains('gv-well'));
  assert.equal(g.getAttribute('role'), 'group', 'a well with buttons is a group, not an image');
  assert.ok(g.querySelector('.gv-stage.gv-monitor') && !g.querySelector('.gv-flow'), 'the canvas stage, not the flow rows');
  assert.equal(h.graph, h.well.view);
  const want = wellTemplate(manifestTemplate(p.manifest), manifestPortsFn(p.manifest), { restack: true, band: true });
  for (const n of want.nodes) assert.equal(h.graph.nodeEl(n.id).style.transform, `translate(${n.x}px, ${n.y}px)`, `${n.id} placed by the canvas layout`);
  assert.deepEqual(h.order, readingOrder(want));
  const label = (id) => p.manifest.graph.nodes.find((n) => n.id === id).label;
  assert.ok(g.getAttribute('aria-label').startsWith(`Workflow graph: ${h.order.map(label).join(' → ')}`), 'the label reads the reading order');
  const id = p.order[1];
  assert.equal(h.graph.nodeEl(id).querySelector('.bchip.model').tagName, 'BUTTON', 'pickable chips on the well');
  h.setNodeTunables(id, { model: 'claude-opus-5-5', effort: 'max' });
  assert.equal(h.graph.nodeEl(id).querySelector('.bchip.model').textContent, 'Opus 5.5');
  const cards = want.nodes.map((n) => h.graph.nodeEl(n.id).style.transform);
  h.relayout(); h.relayout();
  assert.deepEqual(want.nodes.map((n) => h.graph.nodeEl(n.id).style.transform), cards, 'relayout never moves a card (no flow rows)');
  assert.equal(typeof h.setDescriptions, 'function');
  g.querySelector(':scope > .gv-nav [data-nav="expand"]').click();
  assert.deepEqual(opened, [1]);
  const b = renderAutoProposal(p, { doc, chips: false });
  assert.equal(b.parts.graph.querySelector('.nband'), null, 'chips off: the canvas card (its model in the label row)');
  assert.equal(b.parts.graph.querySelector('[data-nav="expand"]'), null, 'no onExpand: no Expand');
  for (const n of manifestTemplate(p.manifest).nodes) assert.equal(b.graph.nodeEl(n.id).style.transform, `translate(${n.x}px, ${n.y}px)`, 'chips off: the template x/y verbatim');
  h.destroy(); b.destroy();
  assert.equal(g.querySelector('.gv-stage'), null);
  assert.equal(g.classList.contains('gv-well'), false);
});

test('canvas passes expandLabel to the well', () => {
  const h = renderAutoProposal(proposalFor(), { doc, onExpand: () => {}, expandLabel: 'Open a larger view' });
  const b = h.parts.graph.querySelector('[data-nav="expand"]');
  assert.equal(b.getAttribute('aria-label'), 'Open a larger view');
  assert.equal(b.title, 'Open a larger view');
});
