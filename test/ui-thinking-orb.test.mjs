// test/ui-thinking-orb.test.mjs — the dotted sphere of an Auto run that is still deciding (ui/public/thinking-orb.mjs):
// a destroyed orb draws no more frames and leaves nothing on the document, and the run page destroys each one it drops.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createThinkingOrb } from '../ui/public/thinking-orb.mjs';
import { proposalFor } from './helpers/auto-proposal-fixture.mjs';
import { runPageOn, helloRun } from './helpers/run-page-boot.mjs';
import { restoreAfter, useSharedApp } from './helpers/shared-app-boot.mjs';

/** A document and a window with hand-cranked frames, a counting 2d context and the theme listeners kept by name. */
function rig() {
  const listeners = [];
  const frames = new Map();
  const seen = { arcs: 0, colourReads: 0 };
  const ctx = { scale() {}, clearRect() {}, beginPath() {}, arc() { seen.arcs += 1; }, fill() {} };
  const node = (tag) => ({ tag, style: {}, children: [], setAttribute() {}, appendChild(c) { this.children.push(c); }, remove() {}, getContext: () => ctx });
  const doc = {
    body: {}, hidden: false, createElement: node,
    addEventListener: (type, fn) => { listeners.push([type, fn]); },
    removeEventListener: (type, fn) => {
      const at = listeners.findIndex((l) => l[0] === type && l[1] === fn);
      if (at >= 0) listeners.splice(at, 1);
    },
  };
  let ids = 0;
  const win = {
    devicePixelRatio: 1,
    requestAnimationFrame: (fn) => { ids += 1; frames.set(ids, fn); return ids; },
    cancelAnimationFrame: (id) => { frames.delete(id); },
    getComputedStyle: () => { seen.colourReads += 1; return { color: 'rgb(24, 24, 27)' }; },
  };
  const crank = () => { const due = [...frames.values()]; frames.clear(); for (const fn of due) fn(); };
  const theme = () => { for (const [type, fn] of [...listeners]) if (type === 'worca:theme') fn(); };
  return { doc, win, frames, listeners, seen, crank, theme };
}

test('a destroyed orb has no frame waiting, hears no theme switch and leaves no listener behind', () => {
  const r = rig();
  const orb = createThinkingOrb({ doc: r.doc, win: r.win, size: 22 });
  const other = createThinkingOrb({ doc: r.doc, win: r.win, size: 22 });
  r.crank();
  assert.ok(r.seen.arcs > 0, 'a live orb draws');
  assert.equal(r.frames.size, 2, 'and asks for its next frame');
  const reads = r.seen.colourReads;
  r.theme();
  assert.equal(r.seen.colourReads, reads + 2, 'each live orb re-reads its ink on a theme switch');
  orb.destroy();
  assert.equal(r.frames.size, 1, 'only the other orb still moves');
  r.theme();
  assert.equal(r.seen.colourReads, reads + 3, 'only the other orb hears the switch');
  other.destroy();
  assert.equal(r.frames.size, 0);
  assert.deepEqual(r.listeners, []);
  const drawn = r.seen.arcs;
  r.crank();
  assert.equal(r.seen.arcs, drawn);
  orb.destroy();   // a second teardown of the same orb is harmless
});

const app = useSharedApp({ before, beforeEach, after });
const bootRunPage = runPageOn(app);

const DECIDING = { version: 2, template: { id: 'wf_auto', name: 'Auto' }, auto: { status: 'deciding', humanInLoop: true }, graph: { nodes: [], wires: [] },
  steps: [{ kind: 'preflight', nodes: [{ id: 'preflight', label: 'Preflight', sub: 'checks' }] }, { kind: 'done', nodes: [{ id: 'done', label: 'Done', sub: 'complete' }] }], feedbacks: [] };

test('an Auto run that pauses, resumes and picks its workflow keeps no orb listener on the document', async (t) => {
  const ctx = await bootRunPage();
  const doc = app.document;
  const live = new Set();
  for (const key of ['addEventListener', 'removeEventListener']) {
    const real = doc[key];
    restoreAfter(t, doc, key);
    doc[key] = function (type, fn, ...rest) {
      if (type === 'worca:theme') { if (key === 'addEventListener') live.add(fn); else live.delete(fn); }
      return real.call(this, type, fn, ...rest);
    };
  }
  const runId = app.uid('orb-');
  const state = (extra) => ctx.dispatch({ type: 'state', runId, steps: [], subAgents: [], ...extra });
  const orbs = () => doc.querySelectorAll('#run-detail .ask-orb').length;
  helloRun(ctx, { runId, stepper: DECIDING });
  ctx.go(`running/${runId}/details/workflow`);
  await app.settle();
  const drawn = orbs();   // the page shows the placeholder in more than one place
  assert.ok(drawn > 0, 'deciding: the orb is drawn');
  assert.equal(live.size, drawn, 'one listener per orb');
  for (let i = 0; i < 2; i += 1) {
    state({ status: 'paused', pauseReason: 'error' });
    assert.deepEqual([orbs(), live.size], [0, 0], 'parked: both are gone');
    state({ status: 'running' });
    assert.deepEqual([orbs(), live.size], [drawn, drawn], 'resumed: new orbs, none of the old listeners');
  }
  state({ status: 'running', stepper: { ...proposalFor().manifest, auto: { status: 'decided', via: 'created', rounds: 1, humanInLoop: true, workflowId: 'wf_x' } } });
  assert.deepEqual([orbs(), live.size], [0, 0], 'decided: the graph took its place');
});
