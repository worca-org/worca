import { parseQuotedMessage } from '../../../ui/public/pinpoint-model.mjs';
import { ctxPercent, ctxLevel, fmtCtx, fmtUsd, fmtWindow, ctxBreakdown, fmtShare, kTok, CTX_COST_HINT } from '../../../ui/public/ask-meter.mjs';
import { pickerGroups, needsHarness } from '../../../ui/public/ask-engine.mjs';
import { modelGroups, HARNESS_EFFORTS } from '../../../src/shared/connections.mjs';
import { button, h as make, svg as svgNode } from '../../../ui/public/dom.mjs';
import { icon, strokeSvg } from '../../../ui/public/icons.mjs';
import { checkMark, iconButton, sizeInput } from '../../../ui/public/ask/composer-parts.mjs';

export { make };

export const ICON = Object.freeze({
  plus: 'M12 5v14M5 12h14',
  chevronDown: 'M6 9l6 6 6-6',
  send: 'M12 19V5M6 11l6-6 6 6',
  camera: ['M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z', 'M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'],
  settings: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6'],
});
export const SIDEBAR_CLASSES = Object.freeze([
  'chat-page', 'chat-convo', 'chat-head', 'chat-dock', 'chat-composer-lead',
  'ask-transcript', 'ask-transcript-col', 'ask-msg', 'ask-user-bubble', 'ask-user-quote', 'ask-user-quote-h', 'ask-user-quote-t',
  'extras-pills', 'extra-pill', 'ask-attachment-pill', 'extra-pill-name', 'ask-answer', 'ask-answer-plain', 'ask-md', 'ask-error-line', 'ask-notice',
  'ask-composer', 'ask-composer-box', 'ask-chips', 'ask-chip', 'ask-chip-quote', 'ask-chip-quote-m', 'ask-chip-quote-k', 'ask-chip-quote-t', 'ask-chip-x',
  'ask-input', 'ask-composer-msg', 'ask-composer-row', 'ask-composer-spacer', 'ask-send', 'ask-stop',
  'wx-app', 'wx-select', 'wx-page-chip', 'wx-sends', 'wx-card', 'wx-card-t', 'wx-card-k', 'wx-state', 'wx-state-t', 'wx-state-k', 'wx-code',
  'wx-state-actions', 'wx-state-body', 'wx-settings', 'wf-disc', 'wf-disc-body', 'field', 'hint', 'wx-settings-body', 'wx-settings-row',
  'btn', 'btn-sm', 'btn-primary', 'btn-quiet', 'btn-icon', 'ic', 'chat-head-btn', 'chat-new-plus',
  'ask-scope-btn', 'ask-scope-label', 'ask-meter', 'ask-meter-cost', 'ask-ctx-ring', 'ask-ctx-ring-track', 'ask-ctx-ring-arc',
  'ask-model-btn', 'ask-model-btn-effort', 'ask-chip-name', 'ask-chip-thumb', 'ask-drop', 'ask-drop-label',
  'menu', 'menu-item', 'ask-pop', 'ask-pop-scope', 'ask-pop-model', 'ask-pop-ctx', 'ask-pop-item', 'ask-pop-caption', 'ask-pop-caption-row', 'ask-pop-caption-meter',
  'ask-pop-empty', 'ask-pop-divider', 'ask-pop-group', 'ask-pop-subgroup', 'ask-model-item', 'ask-model-name', 'ask-model-check', 'ask-model-tag',
  'ask-pop-row-value', 'ask-pop-row-chev',
  'ask-ctx-bar', 'ask-ctx-bar-used', 'ask-ctx-bar-buffer', 'ask-ctx-stat', 'ask-ctx-swatch', 'ask-ctx-stat-name', 'ask-ctx-stat-tokens',
  'ask-ctx-stat-share', 'ask-ctx-foot', 'ask-ctx-hint',
  'wx-settings-check', 'wx-pin-hint', 'wx-settings-paired',
]);

function ctxRing(doc) {
  const ring = (cls, map) => svgNode(doc, 'circle', { class: cls, cx: 8, cy: 8, r: 6, 'stroke-width': '2.5', ...map });
  const arc = ring('ask-ctx-ring-arc', { pathLength: 100, transform: 'rotate(-90 8 8)', 'stroke-dasharray': '0 100' });
  return { svg: svgNode(doc, 'svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' }, ring('ask-ctx-ring-track'), arc), arc };
}

export function buildPageChip(doc, { title, readable, on }, onToggle) {
  const b = make(doc, 'button', `ask-chip wx-page-chip${on ? ' is-on' : ''}`);
  b.type = 'button';
  b.disabled = !readable;
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  b.title = readable ? 'Send the readable text of this page with the next message' : 'Worca cannot read this page';
  b.append(make(doc, 'span', 'ask-chip-name', `${on ? 'Page text: on' : 'Page text: off'} · ${title || 'this page'}`));
  b.addEventListener('click', onToggle);
  return b;
}

export function buildSendsNote(doc, tab, withText, hasQuote, { screenshots = 0, action = null } = {}) {
  if (!tab || (!tab.readable && !tab.url)) return make(doc, 'div', 'wx-sends', tab && tab.reason ? tab.reason : 'No page context: Worca cannot read this page.');
  const parts = tab.readable ? ['page URL', 'title', 'your selection'] : ['page URL', 'title'];
  if (withText && tab.readable) parts.push('the page text');
  if (hasQuote) parts.push('the quoted passage');
  if (screenshots) parts.push(`${screenshots} screenshot${screenshots === 1 ? '' : 's'} with their page details`);
  if (action && action.runId) parts.push('the running worca run it belongs to');
  return make(doc, 'div', 'wx-sends', `Sends with your message: ${parts.join(', ')}.`);
}

export const THREAD_LIST_MAX = 50;
export function upsertThread(list, t) {
  if (!t || typeof t.id !== 'string') return list;
  const i = list.findIndex((x) => x.id === t.id);
  if (i === -1) return [{ id: t.id, title: t.title ?? null, updatedAt: t.updatedAt ?? null }, ...list].slice(0, THREAD_LIST_MAX);
  const next = list.slice();
  next[i] = { ...list[i], title: t.title ?? list[i].title ?? null, updatedAt: t.updatedAt ?? list[i].updatedAt ?? null };
  return next;
}

export function retitleThread(list, id, title) {
  const i = list.findIndex((x) => x.id === id);
  if (i === -1) return list;
  const next = list.slice();
  next[i] = { ...list[i], title: title ?? null };
  return next;
}

export const dropThread = (list, id) => list.filter((x) => x.id !== id);

export function threadOptions(list, openId) {
  const rows = openId && !list.some((t) => t.id === openId) ? [{ id: openId, title: null }, ...list] : list;
  return [
    { value: '', label: 'New chat', selected: !openId },
    ...rows.map((t) => ({ value: t.id, label: t.title || 'Untitled chat', selected: t.id === openId })),
  ];
}

export function buildNewChatButton(doc, className, onClick) {
  return button(doc, null, { variant: 'quiet', cls: `btn-icon ${className} chat-new-plus`, icon: strokeSvg(doc, ICON.plus, { size: 16 }),
    title: 'New chat', label: 'New chat', data: { askNewBtn: '' }, onClick });
}

export const NO_PROJECT_TITLE = 'Chat scope: No project';

export function scopeModel({ status, projects = [], workspaces = [], scope = null, names = null }) {
  const pin = scope && scope.pinned ? (scope.workspaceId ? `w:${scope.workspaceId}` : scope.projectKey ? `p:${scope.projectKey}` : null) : null;
  const nameOf = (v) => (names && names.get(v)) || v.slice(2);
  if (status === 'loading' || status === 'error') return { kind: status, pinned: !!pin, label: pin ? nameOf(pin) : null };
  const P = projects.map((p) => ({ value: `p:${p.key}`, label: p.name || p.key }));
  const W = workspaces.map((w) => ({ value: `w:${w.id}`, label: w.name || w.id }));
  if (pin && ![...P, ...W].some((o) => o.value === pin)) (pin.startsWith('w:') ? W : P).unshift({ value: pin, label: nameOf(pin) });
  if (!P.length && !W.length) return { kind: 'empty' };
  const hit = pin && [...P, ...W].find((o) => o.value === pin);
  return { kind: 'select', value: pin || 'auto', pinned: !!pin, label: hit ? hit.label : null, projects: P, workspaces: W };
}

export function patchScopePill(btn, label, m) {
  const pinned = !!m.pinned;
  label.textContent = pinned ? (m.label || 'Pinned') : 'No project';
  btn.classList.toggle('is-pinned', pinned);
  btn.toggleAttribute('data-pinned', pinned);
  btn.title = pinned ? `This chat is pinned to ${m.label}` : NO_PROJECT_TITLE;
}

export function fillScopePopover(doc, panel, m, { onPick, onRetry, onOpen }) {
  panel.appendChild(make(doc, 'div', 'ask-pop-caption', 'Chat scope'));
  if (m.kind === 'loading') { panel.appendChild(make(doc, 'div', 'ask-pop-empty', 'Loading projects…')); return; }
  if (m.kind === 'error') {
    panel.append(make(doc, 'div', 'ask-pop-empty', 'Couldn\'t load projects'), menuItem(doc, 'ask-scope-item', 'Retry', onRetry));
    return;
  }
  const any = menuItem(doc, 'ask-scope-item', 'No project', () => onPick('auto'), { checked: m.kind !== 'select' || !m.pinned });
  any.title = NO_PROJECT_TITLE;
  panel.appendChild(any);
  if (m.kind === 'empty') {
    panel.append(make(doc, 'div', 'ask-pop-divider'), make(doc, 'div', 'ask-pop-empty', 'No projects in this Worca yet'), menuItem(doc, 'ask-scope-item', 'Open Worca', onOpen));
    return;
  }
  for (const [caption, list] of [['Projects', m.projects], ['Workspaces', m.workspaces]]) {
    if (!list.length) continue;
    panel.append(make(doc, 'div', 'ask-pop-divider'), make(doc, 'div', 'ask-pop-caption', caption));
    for (const o of list) panel.appendChild(menuItem(doc, 'ask-scope-item', o.label, () => onPick(o.value), { checked: m.value === o.value }));
  }
}

export function createPopovers(doc, host) {
  let cur = null;
  const items = (p) => [...p.querySelectorAll('.ask-pop-item:not(:disabled)')];
  const onDocDown = (e) => { if (cur && !cur.panel.contains(e.target) && !cur.trigger.contains(e.target)) close({ focusTrigger: false }); };
  function close({ focusTrigger = true } = {}) {
    if (!cur) return;
    const { panel, trigger } = cur;
    cur = null;
    panel.remove();
    trigger.setAttribute('aria-expanded', 'false');
    doc.removeEventListener('pointerdown', onDocDown, true);
    if (focusTrigger) { try { trigger.focus(); } catch {} }
  }
  const focusFirst = (panel) => { const first = items(panel)[0]; if (first) { first.tabIndex = 0; try { first.focus(); } catch {} } };
  const onKey = (e) => {
    if (!cur) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    const list = items(cur.panel);
    if (!list.length) return;
    const i = list.indexOf(doc.activeElement);
    const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : null;
    if (to == null) return;
    e.preventDefault();
    const it = list[(to + list.length) % list.length];
    it.tabIndex = 0;
    it.focus();
  };
  return {
    isOpen: (trigger) => !!cur && (!trigger || cur.trigger === trigger),
    close,
    open(trigger, panelClass, build) {
      if (cur && cur.trigger === trigger) { close({ focusTrigger: false }); return null; }
      close({ focusTrigger: false });
      const panel = make(doc, 'div', `menu ask-pop ${panelClass}`);
      panel.setAttribute('role', 'menu');
      panel.addEventListener('keydown', onKey);
      build(panel);
      host.appendChild(panel);
      trigger.setAttribute('aria-expanded', 'true');
      cur = { panel, trigger, build };
      doc.addEventListener('pointerdown', onDocDown, true);
      focusFirst(panel);
      return panel;
    },
    rebuild() {
      if (!cur) return;
      const had = cur.panel.contains(doc.activeElement);
      cur.panel.replaceChildren();
      cur.build(cur.panel);
      if (had) focusFirst(cur.panel);
    },
  };
}

export function menuItem(doc, className, label, onPick, { checked = false, disabled = false, labelClass = 'ask-model-name' } = {}) {
  const b = make(doc, 'button', `menu-item ask-pop-item ${className}`.trim());
  b.type = 'button';
  b.setAttribute('role', 'menuitem');
  b.tabIndex = -1;
  b.disabled = disabled;
  b.appendChild(make(doc, 'span', labelClass, label));
  if (checked) b.appendChild(checkMark(doc));
  if (onPick && !disabled) b.addEventListener('click', onPick);
  return b;
}

const tag = (doc, text, variant, title) => { const t = make(doc, 'span', `ask-model-tag ${variant}`, text); if (title) t.title = title; return t; };

export function fillModelPopover(doc, panel, { catalog, pick, lock, pane = 'main', onModel, onEffort, onPane }) {
  const models = (catalog && Array.isArray(catalog.models) ? catalog.models : []).filter((m) => m && !m.hidden);
  const entry = (catalog && Array.isArray(catalog.models) ? catalog.models : []).find((m) => pick && m.id === pick.model) || null;
  if (pane === 'effort') {
    const back = menuItem(doc, 'ask-pane-back', '‹ Effort', () => onPane('main'), { labelClass: null });
    back.setAttribute('data-ask-pane-back', '');
    panel.append(back, make(doc, 'div', 'ask-pop-divider'));
    const efforts = entry && Array.isArray(entry.efforts) ? entry.efforts : HARNESS_EFFORTS.claude;
    for (const e of efforts) panel.appendChild(menuItem(doc, 'ask-effort-item', e, () => onEffort(e), { checked: !!pick && pick.effort === e }));
    return;
  }
  const sections = pickerGroups(models, { lock, active: lock, notReady: catalog && catalog.notReady, current: pick ? pick.model : null });
  if (needsHarness(catalog, models, { lock, active: lock, current: pick ? pick.model : null })) {
    panel.appendChild(make(doc, 'div', 'ask-pop-empty', 'No harness on this machine can run a chat yet. Set one up from the model picker in Chat in the Worca app.'));
    return;
  }
  for (const g of sections) {
    if (sections.length > 1 || lock) panel.appendChild(make(doc, 'div', 'ask-pop-group', g.label));
    const conns = modelGroups(g.models, { engine: g.engine });
    for (const c of conns) {
      if (conns.length > 1) panel.appendChild(make(doc, 'div', 'ask-pop-subgroup', c.label));
      for (const m of c.models) {
        const it = menuItem(doc, 'ask-model-item', m.label || m.id, () => onModel(m.id));
        if (m.costUnreliable) it.appendChild(tag(doc, '⚠cost', 'is-warn', 'This model reported no cost while consuming tokens; chat spend may not count toward the budget.'));
        if (Array.isArray(m.secretsMissing) && m.secretsMissing.length) {
          it.appendChild(tag(doc, 'secret not set', 'is-err', `${m.secretsMissing.join(', ')} is not set; configure it in the ${m.plugin ? `“${m.plugin}” ` : ''}plugin's Model secrets, or this model will fail.`));
        }
        if (m.needsSignIn) it.appendChild(tag(doc, 'needs sign-in', 'is-err', m.signInMessage || 'The provider behind this model is not usable yet; Models › Providers.'));
        if (g.notReady) it.appendChild(tag(doc, 'not installed', 'is-warn', g.notReady));
        if (pick && m.id === pick.model) it.appendChild(checkMark(doc));
        panel.appendChild(it);
      }
    }
  }
  if (lock) panel.appendChild(make(doc, 'div', 'ask-pop-empty', 'To move this chat to another engine, use the model picker in Chat in the Worca app.'));
  panel.appendChild(make(doc, 'div', 'ask-pop-divider'));
  const noEffort = !!(entry && entry.noEffort);
  const row = menuItem(doc, 'ask-effort-row', 'Effort', noEffort ? null : () => onPane('effort'), { disabled: noEffort, labelClass: null });
  row.setAttribute('data-ask-effort-row', '');
  if (noEffort) {
    row.title = 'This model takes no reasoning effort, so none is sent.';
    row.appendChild(make(doc, 'span', 'ask-pop-row-value', 'not supported'));
  } else {
    row.append(make(doc, 'span', 'ask-pop-row-value', pick ? pick.effort : ''), make(doc, 'span', 'ask-pop-row-chev', '›'));
  }
  panel.appendChild(row);
}

export function meterState(totals) {
  const t = totals || {};
  const lu = t.live && t.live.usage ? t.live.usage : null;
  const rawCtx = lu && Number.isFinite(lu.ctx) ? lu.ctx : t.ctx;
  const rawWin = lu && Number.isInteger(lu.ctxWindow) ? lu.ctxWindow : t.ctxWindow;
  const ctx = Number.isFinite(rawCtx) ? rawCtx : null;
  const win = Number.isInteger(rawWin) ? rawWin : null;
  const pct = ctxPercent(ctx, win);
  const fill = pct != null ? +Math.min(100, (ctx / win) * 100).toFixed(2) : 0;
  const lv = t.live || null;
  const liveCost = lv ? (Number.isFinite(lv.costUsd) ? lv.costUsd : (Number.isFinite(lv.estimatedCostUsd) ? lv.estimatedCostUsd : null)) : null;
  const cost = liveCost != null ? `≈${fmtUsd((Number.isFinite(t.costUsd) ? t.costUsd : 0) + liveCost)}` : (t.costUsd == null ? '' : (fmtUsd(t.costUsd) || ''));
  return { ctx, win, pct, fill, level: ctxLevel(ctx, win), figure: fmtCtx(ctx, win), cost };
}

export function patchMeter(refs, s) {
  refs.meterCost.textContent = s.cost;
  refs.ctxArc.setAttribute('stroke-dasharray', `${s.fill} 100`);
  if (s.figure) refs.ctxBtn.title = `${s.figure}${s.pct != null ? ` · ${s.pct}%` : ''}`;
  else refs.ctxBtn.removeAttribute('title');
  refs.ctxBtn.classList.toggle('is-ctx-warn', s.level === 'warn');
  refs.ctxBtn.classList.toggle('is-ctx-high', s.level === 'high');
  refs.ctxBtn.setAttribute('aria-label', s.pct != null ? `Context window, ${s.pct}% full` : 'Context window');
}

const levelClass = (level) => (level === 'warn' || level === 'high' ? ` is-ctx-${level}` : '');

export function fillCtxPopover(doc, p, s) {
  const { ctx, win } = s;
  const b = ctxBreakdown(ctx, win);
  p.setAttribute('aria-label', 'Context window');
  const head = make(doc, 'div', 'ask-pop-caption-row');
  head.append(make(doc, 'span', 'ask-pop-caption', 'Context window'), make(doc, 'span', 'ask-pop-caption-meter', b ? `${kTok(ctx)} / ${fmtWindow(win)} (${b.pct}%)` : (ctx > 0 ? kTok(ctx) : '')));
  p.appendChild(head);
  if (!b) {
    p.appendChild(make(doc, 'div', 'ask-pop-empty', 'The window shows after the first answer.'));
  } else {
    const bar = make(doc, 'div', 'ask-ctx-bar');
    bar.setAttribute('aria-hidden', 'true');
    const used = make(doc, 'span', `ask-ctx-bar-used${levelClass(b.level)}`);
    used.style.width = `${+Math.min(100, (ctx / win) * 100).toFixed(2)}%`;
    bar.appendChild(used);
    const hatch = Math.min(b.buffer, Math.max(0, win - ctx));
    if (hatch > 0) {
      const buf = make(doc, 'span', 'ask-ctx-bar-buffer');
      buf.style.width = `${+((hatch / win) * 100).toFixed(2)}%`;
      bar.appendChild(buf);
    }
    p.appendChild(bar);
    for (const [key, name, n] of [['used', 'Used', b.used], ['buffer', 'Autocompact buffer', b.buffer], ['free', 'Free space', b.free]]) {
      if (key === 'buffer' && n <= 0) continue;
      const r = make(doc, 'div', `ask-ctx-stat${key === 'used' ? levelClass(b.level) : ''}`);
      r.dataset.stat = key;
      r.append(make(doc, 'span', 'ask-ctx-swatch'), make(doc, 'span', 'ask-ctx-stat-name', name), make(doc, 'span', 'ask-ctx-stat-tokens', kTok(n)), make(doc, 'span', 'ask-ctx-stat-share', fmtShare(n, win)));
      p.appendChild(r);
    }
    p.appendChild(b.level === 'high'
      ? make(doc, 'div', 'ask-ctx-foot is-ctx-high', 'Compaction soon')
      : make(doc, 'div', 'ask-ctx-foot', `${kTok(b.untilCompact)} until auto-compact`));
  }
  if (ctx >= CTX_COST_HINT) p.appendChild(make(doc, 'div', 'ask-ctx-hint', `Each message re-sends about ${(ctx / 1000).toFixed(1)}k tokens.`));
  if (s.cost) p.appendChild(make(doc, 'div', 'ask-ctx-hint', `This chat so far: ${s.cost}`));
}

export function buildComposer(doc, o) {
  const call = (fn, ...a) => { if (typeof fn === 'function') fn(...a); };
  const wrap = make(doc, 'div', 'ask-composer');
  const box = make(doc, 'div', 'ask-composer-box');
  const lead = make(doc, 'div', 'chat-composer-lead');
  lead.setAttribute('data-chat-composer-lead', '');
  const chips = make(doc, 'div', 'ask-chips');
  chips.hidden = true;
  const input = doc.createElement('textarea');
  input.className = 'ask-input';
  input.rows = 1;
  input.placeholder = o.placeholder;
  input.addEventListener('input', () => { sizeInput(input); o.onInput(input.value); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); o.onSend(); } });
  input.addEventListener('paste', (e) => call(o.onPaste, e));
  const msg = make(doc, 'div', 'ask-composer-msg');
  msg.hidden = true;
  const row = make(doc, 'div', 'ask-composer-row');
  const file = doc.createElement('input');
  file.type = 'file';
  file.multiple = true;
  file.hidden = true;
  file.addEventListener('change', () => { const fs = [...(file.files || [])]; file.value = ''; if (fs.length) call(o.onFiles, fs); });
  const attach = iconButton(doc, 'btn btn-quiet btn-icon', 'Attach files', ICON.plus, () => file.click());
  attach.setAttribute('data-ask-attach-btn', '');
  const capture = iconButton(doc, 'btn btn-quiet btn-icon', 'Capture an area of the page', ICON.camera, () => call(o.onCapture));
  capture.setAttribute('data-wx-capture-btn', '');
  const scope = make(doc, 'button', 'btn btn-sm btn-quiet ask-scope-btn');
  scope.type = 'button';
  scope.setAttribute('data-ask-scope-btn', '');
  scope.setAttribute('aria-haspopup', 'menu');
  scope.title = NO_PROJECT_TITLE;
  const scopeLabel = make(doc, 'span', 'ask-scope-label', 'No project');
  scope.append(scopeLabel, strokeSvg(doc, ICON.chevronDown, { size: 11 }));
  scope.addEventListener('click', () => call(o.onScope, scope));
  const spacer = make(doc, 'span', 'ask-composer-spacer');
  const meter = make(doc, 'span', 'ask-meter');
  meter.setAttribute('data-ask-meter', '');
  const meterCost = make(doc, 'span', 'ask-meter-cost', '');
  const ctxBtn = make(doc, 'button', 'btn btn-sm btn-quiet btn-icon ask-ctx-ring');
  ctxBtn.type = 'button';
  ctxBtn.setAttribute('data-ask-ctx-btn', '');
  ctxBtn.setAttribute('aria-haspopup', 'menu');
  ctxBtn.setAttribute('aria-expanded', 'false');
  ctxBtn.setAttribute('aria-label', 'Context window');
  const ring = ctxRing(doc);
  ctxBtn.appendChild(ring.svg);
  ctxBtn.addEventListener('click', () => call(o.onCtx, ctxBtn));
  meter.append(meterCost, ctxBtn);
  const model = make(doc, 'button', 'btn btn-sm btn-quiet ask-model-btn');
  model.type = 'button';
  model.setAttribute('data-ask-model-btn', '');
  model.setAttribute('aria-haspopup', 'menu');
  const modelEngine = make(doc, 'span', 'ask-model-btn-engine', '');
  modelEngine.hidden = true;
  const modelLabel = make(doc, 'span', 'ask-model-btn-label', '');
  const modelEffort = make(doc, 'span', 'ask-model-btn-effort', '');
  model.append(modelEngine, modelLabel, modelEffort, strokeSvg(doc, ICON.chevronDown, { size: 12 }));
  model.addEventListener('click', () => call(o.onModel, model));
  const send = make(doc, 'button', 'btn btn-primary btn-icon ask-send');
  send.type = 'button';
  send.setAttribute('data-ask-send', '');
  send.setAttribute('aria-label', 'Send');
  send.appendChild(strokeSvg(doc, ICON.send, { size: 15, stroke: 2.2 }));
  send.addEventListener('click', o.onSend);
  const stop = make(doc, 'button', 'btn btn-icon ask-stop');
  stop.type = 'button';
  stop.setAttribute('data-ask-stop', '');
  stop.setAttribute('aria-label', 'Stop');
  stop.hidden = true;
  stop.append(svgNode(doc, 'svg', { width: 10, height: 10, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': 'true' },
    svgNode(doc, 'rect', { x: 6, y: 6, width: 12, height: 12, rx: 2 })));
  stop.addEventListener('click', o.onStop);
  row.append(file, attach, capture, scope, spacer, meter, model, send, stop);
  box.append(lead, chips, input, msg, row);
  wrap.appendChild(box);
  return { el: wrap, lead, chips, input, msg, file, attach, capture, scope, scopeLabel, meter, meterCost, ctxBtn, ctxArc: ring.arc, model, modelEngine, modelLabel, modelEffort, send, stop };
}

export function buildDropOverlay(doc) {
  const d = make(doc, 'div', 'ask-drop');
  d.setAttribute('data-ask-drop', '');
  d.setAttribute('aria-hidden', 'true');
  d.hidden = true;
  d.appendChild(make(doc, 'span', 'ask-drop-label', 'Drop files to attach'));
  return d;
}

export function buildFileChip(doc, f, onRemove) {
  const chip = make(doc, 'span', 'ask-chip');
  if (f.attKind === 'image' && f.dataBase64) {
    const img = doc.createElement('img');
    img.className = 'ask-chip-thumb';
    img.alt = f.name;
    img.src = `data:${f.mime};base64,${f.dataBase64}`;
    chip.appendChild(img);
  }
  chip.appendChild(make(doc, 'span', 'ask-chip-name', f.name));
  if (f.capture) chip.title = `Screenshot of ${f.capture.url}`;
  const x = make(doc, 'button', 'ask-chip-x');
  x.append(icon(doc, 'x', 12));
  x.type = 'button';
  x.setAttribute('aria-label', `Remove ${f.name}`);
  x.addEventListener('click', onRemove);
  chip.appendChild(x);
  return chip;
}

export function renderAnswerInto(div, text, renderer, { live = false } = {}) {
  const out = renderer.render(text);
  if (out.kind === 'md') {
    div.classList.add('ask-md');
    div.classList.remove('ask-answer-plain');
    div.replaceChildren(out.frag);
    if (!live && typeof renderer.highlight === 'function') renderer.highlight(div);
  } else {
    div.classList.add('ask-answer-plain');
    div.classList.remove('ask-md');
    div.textContent = text;
  }
}

export function buildAttachmentPill(doc, b) {
  const pill = make(doc, 'span', 'extra-pill ask-attachment-pill');
  pill.appendChild(make(doc, 'span', 'extra-pill-name', b.name || '(attachment)'));
  return pill;
}

export function buildRow(doc, row, { text, live, renderer, sentQuote = null, openInWorca }) {
  const wrap = make(doc, 'div', `ask-msg ask-msg-${row.role}`);
  if (row.role === 'user') {
    const parsed = parseQuotedMessage(row.text || '');
    const quote = parsed.quote || sentQuote;
    const rest = parsed.quote ? parsed.rest : (row.text || '');
    if (quote) {
      const card = make(doc, 'div', 'ask-user-quote');
      card.append(make(doc, 'div', 'ask-user-quote-h', quote.src ? `From ${quote.src}` : 'Quoted'), make(doc, 'div', 'ask-user-quote-t', quote.text));
      wrap.appendChild(card);
    }
    if (!quote || rest) wrap.appendChild(make(doc, 'div', 'ask-user-bubble', rest));
    const atts = (row.blocks || []).filter((b) => b && b.kind === 'attachment');
    if (atts.length) {
      const pills = make(doc, 'div', 'extras-pills ask-user-pills');
      for (const b of atts) pills.appendChild(buildAttachmentPill(doc, b));
      wrap.appendChild(pills);
    }
    return { el: wrap, answer: null };
  }
  if (row.role === 'system') {
    const notices = (row.blocks || []).filter((b) => b && (b.kind === 'notice' || (b.kind === 'divider' && b.engineSwitch)));
    for (const b of notices.length ? notices : [{ text: row.text }]) { const n = make(doc, 'div', 'ask-notice'); n.appendChild(make(doc, 'span', null, b.text || '')); wrap.appendChild(n); }
    return { el: wrap, answer: null };
  }
  const answer = make(doc, 'div', 'ask-answer');
  wrap.appendChild(answer);
  renderAnswerInto(answer, text(row), renderer, { live: live(row) });
  for (const b of row.blocks || []) {
    if (!b) continue;
    if (b.kind === 'notice') { const n = make(doc, 'div', 'ask-notice'); n.appendChild(make(doc, 'span', null, b.text || '')); wrap.appendChild(n); }
    else if (b.kind === 'card') {
      const card = make(doc, 'div', 'wx-card');
      card.append(make(doc, 'div', 'wx-card-t', (b.card && (b.card.title || b.card.brief)) || 'Card'), make(doc, 'div', 'wx-card-k', 'Act on this card in Worca.'));
      const open = make(doc, 'button', 'btn', 'Open in Worca');
      open.type = 'button';
      open.addEventListener('click', openInWorca);
      card.append(open);
      wrap.appendChild(card);
    }
  }
  if (row.status === 'error') {
    const classified = (row.blocks || []).some((b) => b && b.kind === 'notice' && (b.errorClass || b.codexSetup));
    if (!classified) {
      const explained = (row.blocks || []).some((b) => b && b.kind === 'notice');
      if (row.errorMessage) wrap.appendChild(make(doc, 'div', 'ask-error-line', row.errorMessage));
      else if (!explained) wrap.appendChild(make(doc, 'div', 'ask-error-line', 'This turn ended with an error.'));
    }
  }
  return { el: wrap, answer };
}

export function stateNodes(doc, kind, props = {}) {
  const T = {
    offline: props.reason
      ? ['Worca could not load this chat', `Worca at ${props.baseUrl} answered with an error: ${props.reason}`]
      : ['Worca isn\'t running', `Nothing answers at ${props.baseUrl}. Start it with "worca ui" (or "npx @worca/app"), then try again.`],
    unpaired: ['Connect to Worca', 'Pair this browser with your local Worca. Worca will ask you to approve it.'],
    pairing: ['Approve in Worca', 'Worca shows a prompt with this code. Approve it there only if the codes match.'],
    denied: ['Pairing was declined', 'Worca declined this browser. You can ask again.'],
    expired: ['The pairing request expired', 'Nobody answered in time. Ask again.'],
    remote: ['Local Worca only', 'This Worca has remote access on; the browser extension works with a local Worca only.'],
  }[kind];
  const out = [make(doc, 'h2', 'wx-state-t', T[0]), make(doc, 'p', 'wx-state-k', T[1])];
  if (kind === 'pairing') out.push(make(doc, 'div', 'wx-code mono', props.code));
  return out;
}

export function buildSettings(doc, { value, onSave, pinpointOnSelect = false, onPinpoint = () => {} }) {
  const d = make(doc, 'details', 'wf-disc wx-settings');
  d.append(make(doc, 'summary', null, 'Settings'));
  const body = make(doc, 'div', 'field wf-disc-body wx-settings-body');
  const check = make(doc, 'label', 'wx-settings-check');
  const pinpoint = doc.createElement('input');
  pinpoint.type = 'checkbox';
  pinpoint.id = 'wx-pinpoint-select';
  pinpoint.checked = !!pinpointOnSelect;
  pinpoint.addEventListener('change', () => onPinpoint(pinpoint.checked));
  check.append(pinpoint, doc.createTextNode(' Show Pinpoint when I select text'));
  const pinHint = make(doc, 'p', 'hint wx-pin-hint', pinHintText('Alt+Shift+W'));
  body.append(check, pinHint);
  const label = make(doc, 'label', null, 'Worca address');
  label.htmlFor = 'wx-base-url';
  const row = make(doc, 'div', 'wx-settings-row');
  const input = make(doc, 'input', 'input');
  input.id = 'wx-base-url';
  input.type = 'text';
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.value = value;
  input.addEventListener('input', () => input.setCustomValidity(''));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); onSave(input.value); } });
  const save = make(doc, 'button', 'btn btn-sm', 'Save');
  save.type = 'button';
  save.addEventListener('click', () => onSave(input.value));
  row.append(input, save);
  body.append(label, row, make(doc, 'p', 'hint', 'Only 127.0.0.1 or localhost. Saving forgets the pairing.'));
  d.append(body);
  let shown = value;
  const reset = (v) => { shown = v; input.value = v; input.setCustomValidity(''); };
  return {
    el: d,
    input,
    pinpoint,
    pinHint,
    setPinpoint(on) { pinpoint.checked = !!on; },
    setShortcut(key) { pinHint.textContent = pinHintText(key); },
    sync(v) { if (v !== shown) reset(v); },
    reset,
    invalid(msg) { input.setCustomValidity(msg); input.reportValidity(); },
  };
}

export function pinHintText(key) {
  return key ? `Off: select text, then press the Pinpoint shortcut (${key}).` : 'Off: select text, then set a Pinpoint shortcut in the browser\'s extension shortcuts.';
}
