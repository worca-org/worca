// ui/public/shape/run-agents.mjs — Shaper small runs C2 (D14): the run panel's Agents section, shared by the side
// panel and the live run page. One `.srows` list of check rows (buildCheckRows) under the Overview's section head,
// painted from the run's snapshot by the one word source (src/shared/shape/run-agents.mjs). A run without a Care plan
// has no section. Slice 10: a flag-started run's Agents tab body, its count's level and the one linking line.
import { runAgentRows, agentDetail } from '../../../src/shared/shape/run-agents.mjs';
import { buildCheckRows } from './check-row.mjs';
import { paintWorkLine } from './work-line.mjs';
import { tagLevel } from '../ui-level.mjs';

const el = (doc, tag, cls, text) => { const e = doc.createElement(tag); e.className = cls; if (text != null) e.textContent = text; return e; };

/** Paints (or removes) the Agents section inside `host`. Idempotent: a repaint updates the same element. D2 (D13):
 *  `stored` (the `/slice` answer's stored facts) puts a done row's detail in place of the word `done` (✓ says done).
 *  Slice 7 (D9): `working` (a marked run, the flag on) words a live fix outside Build as `fixing`. */
export function mountRunAgents(host, snap, { stored, working = false } = {}) {
  if (!host) return null;
  const doc = host.ownerDocument;
  let box = host.querySelector(':scope > .run-agents');
  const rows = runAgentRows(snap, { working, criteria: working });
  if (!rows.length) { if (box) box.remove(); return null; }
  if (!box) {
    box = el(doc, 'div', 'plan-body srows run-agents');
    box.append(el(doc, 'h3', 'shape-cl-title', 'Agents'), el(doc, 'p', 'shape-cl-caption', ''), el(doc, 'div', 'plan-checks'));
    host.append(box);
  }
  box.querySelector('.shape-cl-caption').textContent = `${rows.length} · no agent approves its own work`;
  box.querySelector('.plan-checks').replaceChildren(...buildCheckRows(doc, { items: rows.map((r) => ({
    pass: r.word === 'done', mark: r.mark, label: r.name, note: (r.word === 'done' && agentDetail(r, stored)) || r.word, ariaLabel: r.word, textWrap: true,
  })) }));
  return box;
}

/** Slice 10 (D5): paints a flag-started run's Agents tab into `sec`: the role rows (mountRunAgents, with their own
 *  caption), then the "Sub-agents" title and `.rd-run-subagents`, both shown at Expert only. `sessions(el)` paints dev's
 *  sub-agent body and runs only when `sessionsSig` changed since the last paint, in the same element (focus inside it
 *  stays). Idempotent: one of each, in order. Returns the number of role rows. */
export function mountAgentsTab(sec, snap, { stored, working = false, sessions, sessionsSig = '' } = {}) {
  if (!sec) return 0;
  const doc = sec.ownerDocument;
  const box = mountRunAgents(sec, snap, { stored, working });
  let title = sec.querySelector(':scope > .run-agents-sessions-title');
  if (!title) title = tagLevel(el(doc, 'h3', 'shape-cl-title run-agents-sessions-title', 'Sub-agents'), 'expert');
  let body = sec.querySelector(':scope > .rd-run-subagents');
  if (!body) { body = tagLevel(el(doc, 'div', 'rd-run-subagents'), 'expert'); body.__sig = null; }
  if (box ? box.nextElementSibling !== title : title.parentNode !== sec) { if (box) box.after(title); else sec.prepend(title); }
  if (title.nextElementSibling !== body) title.after(body);
  if (typeof sessions === 'function' && body.__sig !== sessionsSig) { body.__sig = sessionsSig; sessions(body); }
  return box ? runAgentRows(snap, { working, criteria: working }).length : 0;
}

/** Slice 10 (I6): a flag-started run's Agents tab count shows at Expert only (below it, the rows it counts are not
 *  drawn). No-op when not `merged`, so every other run's tab bar is unchanged. */
export function markAgentsTab(screen, { merged = false, tabSel, badgeSel } = {}) {
  if (!merged || !screen) return;
  const badge = screen.querySelector(tabSel)?.querySelector(badgeSel);
  if (badge) tagLevel(badge, 'expert');
}

/** Slice 10 (D11): paints (or removes) the one "who is working now" link inside `host`, the split work line with the
 *  run's name in its tooltip and accessible name; hides `host` when `now` is null. `onOpen` (the run page) claims a
 *  click without modifier keys; without it (the run panel) the link is the browser's own. Idempotent: a repaint
 *  updates the same element. Returns the link or null. */
export function mountAgentsNow(host, now, { href = '', onOpen = null } = {}) {
  if (!host) return null;
  let link = host.querySelector(':scope > a.run-agents-now');
  if (!now) { if (link) link.remove(); host.hidden = true; return null; }
  if (!link) {
    link = host.ownerDocument.createElement('a');
    link.className = 'run-agents-now';
    link.addEventListener('click', (e) => {
      const open = link.__onOpen;
      if (!open || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      open();
    });
    host.append(link);
  }
  link.__onOpen = typeof onOpen === 'function' ? onOpen : null;
  link.setAttribute('href', href);
  paintWorkLine(link, { stage: now.stageLabel, detail: now.detail, tail: now.who });
  link.title = now.tip;
  link.setAttribute('aria-label', `Agents: ${now.tip}`);
  host.hidden = false;
  return link;
}

/** Slice 10 (D5): a key of everything dev's sub-agent body (app.js rdAgentsBody) reads from a live run: the sub-agents,
 *  the agent steps' rows, the run's tool, its nodes and its artifact count. The body repaints only when it changes, so
 *  a focused control inside it keeps its focus on the frames in between. */
export function subAgentsSig(run) {
  const r = run || {};
  const steps = (Array.isArray(r.steps) ? r.steps : []).map((s) => s && [s.nodeId, s.executionId, s.cycle, s.ordinal, s.kind, s.title,
    s.status, s.skills, s.graphifyCount, s.modelUsed]);
  const nodes = (r.stepper && r.stepper.graph && Array.isArray(r.stepper.graph.nodes) ? r.stepper.graph.nodes : []).map((n) => n && n.id);
  return JSON.stringify([Array.isArray(r.subAgents) ? r.subAgents : [], steps, r.runEngine || '', nodes,
    Array.isArray(r.artifacts) ? r.artifacts.length : 0]);
}
