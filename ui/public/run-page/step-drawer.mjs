import { createLogDrawer } from '../log-drawer.mjs';
import { compileLogFilter, logLineVisible } from '../log-filter.mjs';
import { copyFromButton } from '../copy-button.mjs';
import { levelAtLeast } from '../ui-level.mjs';
import { sessionRowEl, sessionRowLine } from '../run-sessions-view.mjs';
import { newCycleState } from '../../../src/shared/log-line.mjs';
import { clearLogPlaceholder } from './live-log.mjs';

const DRAWER_STORAGE = { getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v) };
const TARGET_CARDS = '.node[data-node-id], .run-node[data-log-source]';

function logTargetCard(root, t) {
  if (!root || !t) return null;
  for (const el of root.querySelectorAll(TARGET_CARDS)) {
    if (t.node ? el.dataset.nodeId === t.node : (!!t.mark && el.dataset.logSource === t.mark)) return el;
  }
  return null;
}

export function logTargetOpener(root, t) {
  return logTargetCard(root, t) || (root && t && t.session ? root.querySelector(`.gv-sess-head[data-session-id="${t.session}"]`) : null);
}

export function markLogTarget(root, t) {
  if (!root) return;
  const card = logTargetCard(root, t);
  for (const el of root.querySelectorAll('[aria-current="true"]')) if (el !== card && el.matches(TARGET_CARDS)) el.removeAttribute('aria-current');
  if (card) card.setAttribute('aria-current', 'true');
}

export function logsTabShown(tabs) {
  const cell = tabs && tabs.cells.get('logs');
  return !!cell && levelAtLeast((cell.tab && cell.tab.level) || 'simple');
}

export function revealLogDrawer(sec) {
  if (!sec || typeof sec.scrollIntoView !== 'function') return;
  const win = sec.ownerDocument.defaultView;
  const still = !!win && typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches;
  sec.scrollIntoView({ block: 'end', behavior: still ? 'auto' : 'smooth' });
}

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

export function createStepDrawer({ maxLines, buildSwitch, appendLogRec, trimLogDom, pinToBottom }) {
  function mount(sec, { onClose, onOpenInLogs }) {
    const doc = sec.ownerDocument;
    const d = createLogDrawer({ doc, win: doc.defaultView, storage: DRAWER_STORAGE, onClose, onOpenInLogs, tools: buildSwitch() });
    d.el.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('.wf-log-sub button[data-copy]');
      if (b) copyFromButton(b, b.dataset.copy);
    });
    d.body.addEventListener('scroll', () => {
      d.body.__pinned = d.body.scrollTop + d.body.clientHeight >= d.body.scrollHeight - 24;
    });
    sec.appendChild(d.el);
    sec.__drawer = d;
    return d;
  }

  function fill(sec, recs, filter, waiting = '') {
    const body = sec.__drawer.body;
    body.innerHTML = '';
    delete body.dataset.empty;
    const matches = recs.filter(compileLogFilter(filter));
    const frag = body.ownerDocument.createDocumentFragment();
    let cycleState = newCycleState();
    for (const rec of matches.slice(-maxLines)) cycleState = appendLogRec(frag, rec, cycleState);
    body.appendChild(frag);
    if (!matches.length) { body.textContent = waiting || 'No log lines for this step yet.'; body.dataset.empty = '1'; }
    body.__pinned = true;
    body.scrollTop = body.scrollHeight;
    sec._drawerCycle = cycleState;
  }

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
