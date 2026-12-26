import { runLine } from './run-line.mjs';
import { ordinal } from './run-progress.mjs';
import { isObj } from './is.mjs';

export const RING_FORMS = Object.freeze(['starting', 'working', 'paused', 'stopped', 'waiting', 'finished', 'in-review', 'merged']);
const FORM_OF = Object.freeze({ starting: 'starting', working: 'working', paused: 'paused', stopped: 'stopped', waiting: 'waiting',
  ready: 'finished', 'in-review': 'in-review', merged: 'merged' });
const ARC = new Set(['working', 'paused', 'stopped']);
const BEGUN = new Set(['running', 'asking', 'paused', 'stopped', 'failed']);
const FINISHED = new Set(['ready', 'in-review', 'merged']);

const clamp01 = (n) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
const lineOf = (run, model) => runLine({ run, model });

export function ringFill(run, model = null) {
  const steps = isObj(run) ? lineOf(run, model).steps : [];
  if (!steps.length) return clamp01(model && model.progress ? model.progress.fraction : 0);
  let sum = 0;
  for (const s of steps) {
    if (BEGUN.has(s.state)) sum += s.tasks && s.tasks.total > 0 ? s.tasks.done / s.tasks.total : 0.5;
    else if (s.state === 'done' && !s.waits) sum += 1;
  }
  return clamp01(sum / steps.length);
}

function ringOf(model, fill) {
  const m = isObj(model) ? model : null;
  const form = m && !m.prUnknown ? FORM_OF[m.state] : null;
  if (!form) return null;
  const arc = ARC.has(form);
  const fraction = arc ? fill() : FINISHED.has(m.state) ? 1 : 0;
  const word = form === 'finished' ? (m.word && m.word !== 'Ready' ? m.word : 'Finished') : m.word;
  return { form, fraction, pulse: !!m.pulse, label: arc ? `${word}, ${Math.round(fraction * 100)}% of its steps done` : word };
}

export function runRing(model, run) {
  return ringOf(model, () => ringFill(run, model));
}

export function ringValue(model, run) {
  const m = isObj(model) ? model : {};
  if (FINISHED.has(m.state) || m.prNeeds) return 1;
  if (m.state === 'waiting' || m.state === 'starting') return 0;
  return ringFill(run, m);
}

export function groupRing(model, runs) {
  const models = isObj(model) && Array.isArray(model.members) ? model.members : [];
  const list = Array.isArray(runs) ? runs : [];
  return ringOf(model, () => (models.length ? clamp01(models.reduce((a, mm, i) => a + ringValue(mm, list[i]), 0) / models.length) : 0));
}

export function stepAt(model, run) {
  if (!isObj(run)) return null;
  const l = lineOf(run, model);
  const s = l.cur >= 0 ? l.steps[l.cur] : null;
  if (!s) return null;
  let detail = '';
  if (l.tone === 'running') {
    if (s.round >= 2) detail = `${ordinal(s.round)} pass`;
    else if (s.tasks && s.tasks.total >= 2) detail = `task ${Math.min(s.tasks.done + 1, s.tasks.total)} of ${s.tasks.total}`;
    else if (l.also.length) detail = `${l.also.length + 1} steps at once`;
  }
  return { label: s.label, detail };
}
