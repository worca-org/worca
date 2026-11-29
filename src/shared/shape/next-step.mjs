// src/shared/shape/next-step.mjs — the one next step of a marked feature (brief E1 to E6, R-po-5). It picks the first
// open stop in run order from the parts featureView builds and words it through the shared stop description
// (stop-description.mjs describeStop), in both wordings. The status head, the Runs list row and the chat card read this
// one result; none of them writes its own "Your turn" sentence. It never carries an option payload. Pure and
// browser-safe.
import { describeStop, stoppedRunStop, heldRunStop } from './stop-description.mjs';
import { shipStop } from './ship-stops.mjs';
import { verifierStoppedStop } from './verifier.mjs';

const OPEN_MARKS = new Set(['waiting', 'needs-reason']);
const ACT_KEYS = new Set(['held', 'stopped', 'verifier-stopped']);
const YOUR_TURN = /^Your turn: /;

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** A step title's detail line: the title without its "Your turn: " lead, capitalised (the head and the chat card's Split). */
export const detailOf = (title) => capital(String(title || '').replace(YOUR_TURN, ''));
const sliceOf = (parts, index) => (Array.isArray(parts.slices) ? parts.slices.find((s) => s && s.index === index) : null) || null;

/** The run stops of the feature, lowest run index first; a tie goes to the `asks` entry. */
function runCandidates(parts, questionOf) {
  const out = [];
  const asked = new Set();
  for (const a of Array.isArray(parts.asks) ? parts.asks : []) {
    if (!a || !Number.isInteger(a.index)) continue;
    const s = sliceOf(parts, a.index);
    if (a.failed) {
      const stop = stoppedRunStop({ index: a.index, state: 'failed' }, {
        resumeAfter: s?.resumeAfter, resumeHeld: s?.heldResume?.after, rest: parts.open === true,
      });
      if (stop) { out.push({ index: a.index, stop, check: null, title: s?.title }); asked.add(a.index); }
      continue;
    }
    const q = a.pipelineId ? questionOf(a.pipelineId) : null;
    if (q && q.stop) { out.push({ index: a.index, stop: q.stop, check: q.check ?? null, title: s?.title }); asked.add(a.index); }
  }
  const { halted, held } = parts;
  if (halted && !asked.has(halted.index)) {
    const s = sliceOf(parts, halted.index);
    const stop = stoppedRunStop(halted, { resumeAfter: s?.resumeAfter, resumeHeld: s?.heldResume?.after, rest: parts.open === true });
    if (stop) out.push({ index: halted.index, stop, check: null, title: s?.title, after: true });
  }
  if (held && !halted) {
    const stop = heldRunStop(held);
    if (stop) out.push({ index: held.index, stop, check: null, title: sliceOf(parts, held.index)?.title, after: true });
  }
  return out.sort((a, b) => a.index - b.index || (a.after === true) - (b.after === true));
}

/** The Ship step's stop when it is ready with its small-runs facts; null otherwise. */
function shipOf(ship) {
  if (!ship || ship.ready !== true || !ship.smallRuns) return null;
  const sr = ship.smallRuns;
  const marks = (Array.isArray(sr.confirmed) ? sr.confirmed : []).filter((r) => r && OPEN_MARKS.has(r.state)).length;
  const notes = sr.findings?.open ?? 0;
  const prs = Number.isInteger(sr.newPrs) ? sr.newPrs : Array.isArray(sr.order) ? sr.order.length : 0;
  return shipStop({ marks, notes, prs });
}

/** parts: the featureView pieces it reads; questionOf(pipelineId) → {stop, check} | null (server: live(pid).question). */
export function pickNextStop(parts, { questionOf = () => null } = {}) {
  const p = parts || {};
  const ask = typeof questionOf === 'function' ? questionOf : () => null;
  const [first] = runCandidates(p, ask);
  if (first) return { kind: 'stop', key: `run-${first.index}`, stop: first.stop, runTitle: first.title || '', check: first.check };
  if (p.status === 'replanning' && p.replan?.pipelineId) {
    const q = ask(p.replan.pipelineId);
    if (q && q.stop) return { kind: 'stop', key: 'replan', stop: q.stop, runTitle: '', check: q.check ?? null };
  }
  if (p.verify) {
    const q = p.verify.pipelineId ? ask(p.verify.pipelineId) : null;
    const stop = q && q.stop ? q.stop : verifierStoppedStop(p.verify);
    if (stop) return { kind: 'stop', key: 'verifier', stop, runTitle: '', check: q?.check ?? null };
  }
  const ship = shipOf(p.ship);
  if (ship) return { kind: 'ship', key: 'ship', stop: ship };
  if (p.halted?.state === 'paused' || p.verify?.state === 'paused') return { kind: 'paused', key: null };
  return { kind: 'working', key: null };
}

const EMPTY = { word: null, title: null, detail: null, main: null, offReason: null };

/** The reader's words of one pick: the state word, the "Your turn" title, the head's detail and its one main. */
export function describeNextStep(pick, { plain = false } = {}) {
  const kind = pick?.kind || 'working';
  const key = pick?.key ?? null;
  if (kind === 'paused') return { kind, key, ...EMPTY, word: 'Paused' };
  if (kind !== 'stop' && kind !== 'ship') return { kind, key, ...EMPTY };
  const runMatch = /^run-(\d+)$/.exec(String(key));
  const run = runMatch ? Number(runMatch[1]) : null;
  const d = describeStop(pick.stop, { plain: plain === true, runTitle: pick.runTitle || '', check: pick.check ?? null });
  let title; let main = null; let offReason = null; let word = 'Needs you';
  if (!d) {
    const who = plain === true ? (String(pick.runTitle || '').trim() || 'this run') : run !== null ? `run ${run}` : 'Worca';
    title = `Your turn: ${who} asks`;
  } else if (kind === 'ship') {
    title = d.title;
    const open = pick.stop.marks > 0 || pick.stop.notes > 0;
    const m = open ? d.summary : d.main;
    main = { label: m.label, value: m.value, go: m.value, run: null };
    if (!open) word = 'Ready to ship';
  } else {
    title = d.title;
    if (d.main) {
      main = { label: d.main.label, value: d.main.value, go: ACT_KEYS.has(d.key) ? 'act' : 'stop', run };
      offReason = d.offReason ?? null;
    }
  }
  return { kind, key, word, title, detail: detailOf(title), main, offReason };
}

/** The feature's one next step in both wordings; the client picks one by the lead's wording. */
export function nextStepOf(parts, { questionOf } = {}) {
  const pick = pickNextStop(parts, { questionOf });
  return { kind: pick.kind, key: pick.key, technical: describeNextStep(pick, { plain: false }), plain: describeNextStep(pick, { plain: true }) };
}
