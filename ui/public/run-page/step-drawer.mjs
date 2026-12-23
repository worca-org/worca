// ui/public/run-page/step-drawer.mjs — the step log drawer under a run's graph, as both run pages use it. A click on a card
// or a footer row of the Workflow tab opens that step's log in the drawer (../log-drawer.mjs), so the graph stays in view;
// another click retargets it. The drawer filters by its own target ({ node, execution }, a session, or a v1 source), never
// by the Logs tab's filter: that one is narrowed only through the drawer's "Open in Logs". Which page the click came from,
// and where its lines are read, is the page adapter's job (./page-adapter.mjs).
import { createLogDrawer } from '../log-drawer.mjs';
import { compileLogFilter, logLineVisible } from '../log-filter.mjs';
import { copyFromButton } from '../copy-button.mjs';
import { levelAtLeast } from '../ui-level.mjs';
import { sessionRowEl, sessionRowLine } from '../run-sessions-view.mjs';
import { newCycleState } from '../../../src/shared/log-line.mjs';
import { clearLogPlaceholder } from './live-log.mjs';

const DRAWER_STORAGE = { getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v) };
const TARGET_CARDS = '.node[data-node-id], .run-node[data-log-source]';

/** The card a target names (`{ node }`, or a v1 `{ mark }`), or null. */
function logTargetCard(root, t) {
  if (!root || !t) return null;
  for (const el of root.querySelectorAll(TARGET_CARDS)) {
    if (t.node ? el.dataset.nodeId === t.node : (!!t.mark && el.dataset.logSource === t.mark)) return el;
  }
  return null;
}

/** What a click on `t` came from, and where the focus returns on close: its card, or a session's tray header. */
export function logTargetOpener(root, t) {
  return logTargetCard(root, t) || (root && t && t.session ? root.querySelector(`.gv-sess-head[data-session-id="${t.session}"]`) : null);
}

/** Highlight the card the drawer shows; null clears it. */
// An attribute, not a class: the contrast baselines key on a node's class list.
export function markLogTarget(root, t) {
  if (!root) return;
  const card = logTargetCard(root, t);
  for (const el of root.querySelectorAll('[aria-current="true"]')) if (el !== card && el.matches(TARGET_CARDS)) el.removeAttribute('aria-current');
  if (card) card.setAttribute('aria-current', 'true');
}

/** The drawer follows the Logs tab's level (Running: Advanced, History: Expert): a Logs tab the
 *  interface mode hides still exists as a cell, so existence alone is not enough. */
export function logsTabShown(tabs) {
  const cell = tabs && tabs.cells.get('logs');
  return !!cell && levelAtLeast((cell.tab && cell.tab.level) || 'simple');
}

// The drawer is sticky at the window's bottom, so on a short window it sits over the graph's
// lower half. On a click, scroll the Workflow section's end to the window's end: the drawer
// then rests in place under the graph and the graph is fully in view above it.
export function revealLogDrawer(sec) {
  if (!sec || typeof sec.scrollIntoView !== 'function') return;   // jsdom has no layout
  const win = sec.ownerDocument.defaultView;
  const still = !!win && typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches;
  sec.scrollIntoView({ block: 'end', behavior: still ? 'auto' : 'smooth' });
}

/** The drawer's "Inside session …" line for its target's row: the target execution's row, else the node's
 *  newest. Rebuilt only when its words change, so a frame never takes the focus off its copy button. */
export function paintDrawerSessionLine(d, steps, sessionHosts, t) {
  if (!d || typeof d.setSub !== 'function') return;
  const rows = Array.isArray(steps) ? steps : [];
  const row = !t || !t.node ? null
    : (t.execution ? rows.find((x) => x && x.executionId === t.execution) : rows.filter((x) => x && x.nodeId === t.node).at(-1)) || null;
  const line = row ? sessionRowLine(row, sessionHosts) : '';
  const key = line ? `${line}|${row.session.memberAgentId || ''}` : '';
  if (d.__subKey === key) return;
  d.__subKey = key;
  d.setSub(key ? sessionRowEl(d.el.ownerDocument, row, sessionHosts) : null);
}

/**
 * @param {{ maxLines: number, buildSwitch: () => HTMLElement, appendLogRec: Function, trimLogDom: Function, pinToBottom: Function }} deps
 *   the Logs tab's own line cap, Summaries / Raw switch, line builder, DOM cap and coalesced scroll pin.
 */
export function createStepDrawer({ maxLines, buildSwitch, appendLogRec, trimLogDom, pinToBottom }) {
  /** A closed drawer at the end of the Workflow section `sec`, kept as `sec.__drawer`. */
  function mount(sec, { onClose, onOpenInLogs }) {
    const doc = sec.ownerDocument;
    const d = createLogDrawer({ doc, win: doc.defaultView, storage: DRAWER_STORAGE, onClose, onOpenInLogs, tools: buildSwitch() });
    // The session line's copy button: the sub-agent id.
    d.el.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('.wf-log-sub button[data-copy]');
      if (b) copyFromButton(b, b.dataset.copy);
    });
    // Follow the tail only while the reader is at the bottom (one geometry read per scroll, not per line).
    d.body.addEventListener('scroll', () => {
      d.body.__pinned = d.body.scrollTop + d.body.clientHeight >= d.body.scrollHeight - 24;
    });
    sec.appendChild(d.el);
    sec.__drawer = d;
    return d;
  }

  /** Render `recs` through `filter` into the drawer's body (tail-capped like the Logs tab). */
  function fill(sec, recs, filter) {
    const body = sec.__drawer.body;
    body.innerHTML = '';
    delete body.dataset.empty;
    const matches = recs.filter(compileLogFilter(filter));
    const frag = body.ownerDocument.createDocumentFragment();
    let cycleState = newCycleState();
    for (const rec of matches.slice(-maxLines)) cycleState = appendLogRec(frag, rec, cycleState);
    body.appendChild(frag);
    if (!matches.length) { body.textContent = 'No log lines for this step yet.'; body.dataset.empty = '1'; }
    body.__pinned = true;
    body.scrollTop = body.scrollHeight;
    sec._drawerCycle = cycleState;
  }

  /** One new line, when the open drawer's target lets it through. */
  function append(sec, rec, target) {
    const d = sec && sec.__drawer;
    if (!d || sec.hidden || !d.isOpen() || !rec || !target || !logLineVisible(rec, target)) return;
    clearLogPlaceholder(d.body);
    sec._drawerCycle = appendLogRec(d.body, rec, sec._drawerCycle ?? null);
    trimLogDom(d.body);
    if (d.body.__pinned !== false) pinToBottom(d.body, null);
  }

  return { mount, fill, append };
}
