import { fmtTokens, CTX_COST_HINT, kTok, fmtWindow, fmtCtx, fmtShare, ctxBreakdown, fmtUsd } from './ask-meter.mjs';
import { button, h, svg } from './dom.mjs';
import { strokeSvg } from './icons.mjs';

const PIN = ['M12 17v5', 'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z'];
const TRASH = 'M4 7h16M9.5 7V4.8h5V7M6.5 7l.9 12.2h9.2L17.5 7';

export function contextHref(c) {
  const e = encodeURIComponent;
  if (c.kind === 'project') return `#projects/${e(c.id)}`;
  if (c.kind === 'workspace') return `#workspaces/${e(c.id)}`;
  if (c.kind === 'page') return `#${e(c.id)}`;
  if (c.kind === 'run' && typeof c.home === 'string' && c.home) return `#history/${c.home.split('/').map(e).join('/')}/${e(c.id)}`;
  return null;
}

export const validContexts = (list) => (Array.isArray(list) ? list : [])
  .filter((c) => c && typeof c.kind === 'string' && typeof c.id === 'string' && c.id);
export function groupContexts(list) {
  const all = validContexts(list);
  return { asked: all.filter((c) => c.source !== 'chat'), mentioned: all.filter((c) => c.source === 'chat') };
}

export function fmtElapsed(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  return `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, '0')}s`;
}

export function ctxRing(doc) {
  const circle = (cls, more) => svg(doc, 'circle', { class: cls, cx: 8, cy: 8, r: 6, 'stroke-width': 2.5, ...more });
  return svg(doc, 'svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
    circle('ask-ctx-ring-track'),
    circle('ask-ctx-ring-arc', { pathLength: 100, transform: 'rotate(-90 8 8)', 'stroke-dasharray': '0 100' }));
}

export function paintCtxRing(svg, { pct = null, level = null } = {}) {
  if (!svg) return;
  const arc = svg.querySelector('.ask-ctx-ring-arc');
  const fill = Number.isFinite(pct) ? +Math.max(0, Math.min(100, pct)).toFixed(2) : 0;
  if (arc) arc.setAttribute('stroke-dasharray', `${fill} 100`);
  svg.classList.toggle('is-ctx-warn', level === 'warn');
  svg.classList.toggle('is-ctx-high', level === 'high');
}

const levelClass = (level) => (level === 'warn' || level === 'high' ? ` is-ctx-${level}` : '');
const wtShortSha = (c) => (typeof c === 'string' ? c.slice(0, 7) : '');

export function renderContextDetails(doc, host, data, actions = {}, { menu = true } = {}) {
  const d = data || {};
  const make = (tag, className, text) => h(doc, tag, className, text);
  const item = (className, onPick) => {
    const b = button(doc, null, { cls: menu ? `menu-item ask-pop-item ${className}` : className, onClick: onPick });
    if (menu) { b.setAttribute('role', 'menuitem'); b.tabIndex = -1; }
    return b;
  };
  const call = (name, ...args) => { if (typeof actions[name] === 'function') actions[name](...args); };
  const now = typeof d.now === 'function' ? d.now : () => Date.now();

  function popSection(className, title, meter, minLevel) {
    const box = make('div', className);
    if (minLevel) box.dataset.minLevel = minLevel;
    box.appendChild(make('div', 'ask-pop-divider'));
    const head = make('div', 'ask-pop-caption-row');
    head.appendChild(make('span', 'ask-pop-caption', title));
    head.appendChild(make('span', 'ask-pop-caption-meter', meter));
    box.appendChild(head);
    return box;
  }
  function topicRow(c) {
    const href = contextHref(c);
    const mentioned = c.source === 'chat';
    const pinned = c.pinned && !mentioned;
    const row = href ? item('ask-ctx-topic', () => call('openTopic', href)) : make('div', 'ask-ctx-topic');
    if (mentioned) row.classList.add('is-mentioned');
    if (pinned) row.classList.add('is-pinned');
    row.dataset.kind = c.kind;
    row.title = `${c.label || c.id}${mentioned ? ' (mentioned)' : pinned ? ' (pinned)' : ''}`;
    row.appendChild(make('span', 'ask-ctx-swatch'));
    row.appendChild(make('span', 'ask-ctx-topic-name', c.label || c.id));
    if (pinned) {
      row.appendChild(strokeSvg(doc, PIN, { size: 11 }));
      row.appendChild(make('span', 'ask-ctx-topic-pin', 'pinned'));
    }
    row.appendChild(make('span', 'ask-ctx-topic-kind', c.kind));
    return row;
  }
  function topicsSection() {
    const box = make('div', 'ask-ctx-topics');
    const { asked, mentioned } = groupContexts(d.contexts);
    const total = asked.length + mentioned.length;
    const head = make('div', 'ask-pop-caption-row');
    head.appendChild(make('span', 'ask-pop-caption', 'Topics'));
    head.appendChild(make('span', 'ask-pop-caption-meter', total ? String(total) : ''));
    box.appendChild(head);
    if (!total) { box.appendChild(make('div', 'ask-pop-empty', 'No topics yet.')); return box; }
    for (const [key, label, list] of [['asked', 'Asked from', asked], ['mentioned', 'Mentioned in chat', mentioned]]) {
      if (!list.length) continue;
      const g = make('div', 'ask-ctx-topic-group');
      g.dataset.ctxGroup = key;
      g.appendChild(make('div', 'ask-ctx-group', label));
      for (const c of list) g.appendChild(topicRow(c));
      box.appendChild(g);
    }
    return box;
  }
  function agentsSection() {
    const agents = Array.isArray(d.agents) ? d.agents : [];
    const cost = agents.reduce((n, a) => n + (Number.isFinite(a.costUsd) ? a.costUsd : 0), 0);
    const box = popSection('ask-ctx-agents', 'Agents', agents.length ? `${agents.length} · ≈${fmtUsd(cost)}` : '', 'expert');
    if (!agents.length) { box.appendChild(make('div', 'ask-pop-empty', 'No agents spawned yet.')); return box; }
    for (const a of agents) {
      const row = make('div', 'ask-runinfo-row');
      row.appendChild(make('span', `ask-dot${a.status === 'running' ? ' ask-dot-run' : a.status === 'done' ? ' ask-dot-done' : ''}`));
      const col = make('span', 'ask-runinfo-col');
      col.appendChild(make('span', 'ask-runinfo-name', a.label || a.type || 'agent'));
      const sub = make('span', 'ask-runinfo-sub', [a.model, fmtCtx(a.ctx, a.ctxWindow) || fmtTokens(a.tokens), Number.isFinite(a.costUsd) ? `≈${fmtUsd(a.costUsd)}` : null, a.status || null].filter(Boolean).join(' · '));
      sub.title = sub.textContent;
      col.appendChild(sub);
      row.appendChild(col);
      row.appendChild(make('span', 'ask-runinfo-elapsed', fmtElapsed(a.durationMs) || '—'));
      box.appendChild(row);
    }
    return box;
  }
  function renderWorktreeRows(panel, list) {
    for (const w of list) {
      const row = make('div', 'ask-runinfo-row ask-wt-row');
      const col = make('span', 'ask-runinfo-col');
      col.appendChild(make('span', 'ask-runinfo-name', `${w.projectKey} · ${w.ref}@${wtShortSha(w.commit)}`));
      const path = make('span', 'ask-runinfo-sub ask-wt-path', w.path);
      path.title = 'Click to copy';
      path.addEventListener('click', () => call('copyPath', w.path));
      col.appendChild(path);
      row.appendChild(col);
      row.appendChild(make('span', 'ask-runinfo-elapsed', w.createdAt ? fmtElapsed(now() - Date.parse(w.createdAt)) : '—'));
      row.appendChild(button(doc, null, { cls: 'ask-thread-trash', icon: strokeSvg(doc, TRASH, { size: 14, stroke: 1.8 }),
        label: `Remove worktree ${w.worktreeId}`, onClick: (e) => { e.stopPropagation(); call('removeWorktree', w); } }));
      panel.appendChild(row);
    }
  }
  function worktreesSection() {
    const list = Array.isArray(d.worktrees) ? d.worktrees : [];
    if (!list.length || !d.showWorktrees) return null;
    const box = popSection('ask-ctx-worktrees', 'Worktrees', String(list.length), 'expert');
    renderWorktreeRows(box, list);
    return box;
  }

  host.replaceChildren();
  const ctx = d.ctx;
  const win = d.win;
  const b = ctxBreakdown(ctx, win);
  const head = make('div', 'ask-pop-caption-row');
  head.appendChild(make('span', 'ask-pop-caption', 'Context window'));
  head.appendChild(make('span', 'ask-pop-caption-meter', b ? `${kTok(ctx)} / ${fmtWindow(win)} (${b.pct}%)` : (ctx > 0 ? kTok(ctx) : '')));
  host.appendChild(head);
  if (!b) {
    host.appendChild(make('div', 'ask-pop-empty', 'The window shows after the first answer.'));
  } else {
    const bar = make('div', 'ask-ctx-bar');
    bar.setAttribute('aria-hidden', 'true');
    const used = make('span', `ask-ctx-bar-used${levelClass(b.level)}`);
    used.style.width = `${+Math.min(100, (ctx / win) * 100).toFixed(2)}%`;
    bar.appendChild(used);
    const hatch = Math.min(b.buffer, Math.max(0, win - ctx));
    if (hatch > 0) {
      const buf = make('span', 'ask-ctx-bar-buffer');
      buf.style.width = `${+((hatch / win) * 100).toFixed(2)}%`;
      bar.appendChild(buf);
    }
    host.appendChild(bar);
    const rows = [['used', 'Used', b.used], ['buffer', 'Autocompact buffer', b.buffer], ['free', 'Free space', b.free]];
    for (const [key, name, n] of rows) {
      if (key === 'buffer' && n <= 0) continue;
      const r = make('div', `ask-ctx-stat${key === 'used' ? levelClass(b.level) : ''}`);
      r.dataset.stat = key;
      r.appendChild(make('span', 'ask-ctx-swatch'));
      r.appendChild(make('span', 'ask-ctx-stat-name', name));
      r.appendChild(make('span', 'ask-ctx-stat-tokens', kTok(n)));
      r.appendChild(make('span', 'ask-ctx-stat-share', fmtShare(n, win)));
      host.appendChild(r);
    }
    host.appendChild(b.level === 'high'
      ? make('div', 'ask-ctx-foot is-ctx-high', 'Compaction soon')
      : make('div', 'ask-ctx-foot', `${kTok(b.untilCompact)} until auto-compact`));
  }
  if (ctx >= CTX_COST_HINT) host.appendChild(make('div', 'ask-ctx-hint', `Each message re-sends about ${(ctx / 1000).toFixed(1)}k tokens.`));
  host.appendChild(make('div', 'ask-pop-divider'));
  host.appendChild(topicsSection());
  if (d.showAgents !== false) host.appendChild(agentsSection());
  const wts = worktreesSection();
  if (wts) host.appendChild(wts);
}
