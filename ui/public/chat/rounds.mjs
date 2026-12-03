// ui/public/chat/rounds.mjs — Shaper s5 (D16, D21, D23): a plain run card's rounds (snap.rounds from GET /api/ask/runs/:id
// extras) and its stopped watch (snap.watch). Pure: the controller hands each round's live snapshot through `snapOf`.
// The live round's status line is runModel's (its `round` input, from liveRound), not this module's.
import { watchStoppedText } from './pr-watch-words.mjs';
import { icon } from '../icons.mjs';

// The round words, copied from src/shared/shape/feature-log.mjs (plan 08, slice 08-2: a plain run card reads nothing
// from the Shaper). test/old-shaper-imports.test.mjs keeps the two copies equal.
/** Shaper s5 (D21): a fix round's outcome (src/core/pr-watch.mjs fixOutcome) as log words. */
const OUTCOME_REASON = Object.freeze({ 'conflict-markers': 'conflict markers left', 'no-change': 'nothing changed',
  'fix-failed': 'the fix run failed', 'push-refused': 'the push was refused' });
export function roundOutcomeText(o) {
  if (!o || typeof o !== 'object') return '';
  if (o.kind === 'pushed') return o.sha ? `pushed ${o.sha}` : 'pushed';
  if (o.kind === 'ended') return `nothing pushed: the PR was ${o.reason || 'closed'}`;
  return `nothing pushed: ${OUTCOME_REASON[o.reason] || String(o.reason || 'fix-failed').replace(/-/g, ' ')}`;
}
/** Shaper s5 (D16): a round's log line; an outcome, when there is one, takes the place of "stopped". */
export const roundText = (n, words, status = '', outcome = null) =>
  [`Round ${n}`, words, outcome ? roundOutcomeText(outcome)
    : status === 'stopped' || status === 'error' ? 'stopped' : ''].filter(Boolean).join(' · ');

/** @returns {{log: Array<{key: string, run: null, text: string, detail: string[]}>, watch: {text: string, prUrl: string|null}|null}} */
export function roundsModel(snap) {
  const list = (snap && Array.isArray(snap.rounds)) ? snap.rounds : [];
  const lastFix = [...list].reverse().find((r) => r.by === 'watch');
  const wText = watchStoppedText(snap && snap.watch, lastFix ? lastFix.kinds : []);
  const watch = wText ? { text: wText, prUrl: snap.watch.prUrl || null } : null;
  if (!list.length) return { log: [], watch };
  const log = [{ key: 'round-1', run: null, text: roundText(1, snap.title || ''), detail: [] },
    ...list.map((r) => ({ key: `round-${r.round}`, run: null, text: roundText(r.round, r.request, r.status, r.outcome), detail: [] }))];
  return { log, watch };
}

/** The round that is live now, for runModel's `round` input: `{ r, m }` (m: its live snapshot, or null), else null. */
export function liveRound(snap, snapOf = () => null) {
  const list = snap && Array.isArray(snap.rounds) ? snap.rounds : [];
  for (const r of [...list].reverse()) {
    const m = snapOf(r.pipelineId);
    if (m ? m.source === 'live' && !m.terminal : r.status === 'running' || r.status === 'starting') return { r, m };
  }
  return null;
}

const sigOf = (host, list) => { const sig = JSON.stringify(list); if (host.dataset.sig === sig) return false; host.dataset.sig = sig; return true; };
/** Give the focus back to the same row's control after a rebuild (rule: app-js-repaint-drops-focus). */
function keepFocus(doc, host, sel, rebuild) {
  const a = doc.activeElement;
  const key = a && host.contains(a) ? a.closest('[data-key]')?.dataset.key : null;
  rebuild();
  if (key) { const again = host.querySelector(`[data-key="${key}"] ${sel}`); if (again && !again.disabled) again.focus(); }
}

/** A plain run card's log (roundsModel's `log`): per line a check, the run tag when there is one, the words; Show
 *  unfolds a line's detail in place. The plain branch of ui/public/shape/feature-card.mjs paintFeatureLog, copied
 *  (plan 08, slice 08-2). */
export function paintRoundsLog(doc, host, lines) {
  const list = Array.isArray(lines) ? lines : [];
  if (!sigOf(host, list)) return;
  const open = host.__open || (host.__open = new Set());
  keepFocus(doc, host, '.chat-rc-log-show', () => {
    host.replaceChildren();
    host.hidden = !list.length;
    for (const line of list) {
      const li = doc.createElement('li'); li.className = 'chat-rc-log-row'; li.dataset.key = line.key;
      const ic = doc.createElement('span'); ic.className = 'chat-rc-log-check'; ic.appendChild(icon(doc, 'check', 12));
      li.appendChild(ic);
      if (line.run) { const r = doc.createElement('span'); r.className = 'chat-rc-log-run'; r.textContent = `Run ${line.run}`; li.appendChild(r); }
      const t = doc.createElement('span'); t.className = 'chat-rc-log-text'; t.textContent = line.text;
      li.appendChild(t);
      if (Array.isArray(line.detail) && line.detail.length) {
        const body = doc.createElement('ul'); body.className = 'chat-rc-log-detail';
        for (const d of line.detail) { const x = doc.createElement('li'); x.textContent = d; body.appendChild(x); }
        const show = doc.createElement('button'); show.type = 'button'; show.className = 'chat-rc-log-show';
        const set = (on) => { body.hidden = !on; show.textContent = on ? 'Hide' : 'Show'; show.setAttribute('aria-expanded', String(on)); if (on) open.add(line.key); else open.delete(line.key); };
        show.addEventListener('click', () => set(body.hidden));
        set(open.has(line.key));
        li.append(show, body);
      }
      host.appendChild(li);
    }
  });
}
