import { failedTitle } from './action-errors.mjs';
import { guardModal } from './modal-guard.mjs';
import { escapeHtml as esc } from '../../src/shared/html.mjs';

export const UI_LEVELS = Object.freeze(['simple', 'advanced', 'expert']);
export const DEFAULT_UI_LEVEL = 'expert';

export const LEVEL_INFO = Object.freeze({
  simple: Object.freeze({
    label: 'Simple',
    who: 'New to Worca',
    desc: 'Pick a project, describe the task, watch the run, answer its questions and read the result. Nothing here can break a run.',
    adds: 'Shows: New run, Runs, Projects, Workflows (agents and scripts included), budget limits and Chat.',
  }),
  advanced: Object.freeze({
    label: 'Advanced',
    who: 'Regular use',
    desc: 'Control how a run executes and review what it changed: branches, guardrails, per-agent models, the diff, pull requests and your own workflows.',
    adds: 'Adds: Schedules, Statistics, Workspaces, the Marketplace and Connectors pages, memory and the live log.',
  }),
  expert: Object.freeze({
    label: 'Expert',
    who: 'Authoring and team setup',
    desc: 'Everything. Author agents, models and guardrail sets, tune fan-out and loop limits, filter logs by execution and run team metrics.',
    adds: 'Adds: Team metrics, Team policy, the Models page with its catalogue, jobs and providers, diagnostics.',
  }),
});

export const LEVEL_SHORT = Object.freeze({
  simple: 'The core loop: start a run, answer it, read the result.',
  advanced: 'Adds schedules, statistics, the marketplace and connectors.',
  expert: 'Everything, including models, providers and team policy.',
});

export function isUiLevel(v) { return UI_LEVELS.includes(v); }
export function normalizeLevel(v) { return isUiLevel(v) ? v : DEFAULT_UI_LEVEL; }
export function levelRank(v) { return UI_LEVELS.indexOf(normalizeLevel(v)); }

const docOf = (doc) => doc || globalThis.document;

export function currentLevel(doc) {
  const d = docOf(doc);
  return normalizeLevel(d && d.documentElement ? d.documentElement.dataset.level : undefined);
}

export function levelAtLeast(min, doc) { return levelRank(currentLevel(doc)) >= levelRank(min); }

export function levelShows(level, min) { return levelRank(level) >= levelRank(min); }

export function tagLevel(el, min) {
  if (el && isUiLevel(min)) el.dataset.minLevel = min;
  return el;
}

export function keepVisible(el, on) {
  if (!el) return el;
  if (on) el.dataset.levelKeep = '1'; else delete el.dataset.levelKeep;
  return el;
}

export function minLevelFor(el) {
  let best = 'simple';
  for (let n = el; n && n.dataset; n = n.parentElement) {
    if (n.dataset.levelKeep) continue;
    const m = n.dataset.minLevel;
    if (isUiLevel(m) && levelRank(m) > levelRank(best)) best = m;
  }
  return best;
}

export function levelIconSvg(level) {
  const r = levelRank(level);
  const off = (n) => (r < n ? ' class="lv-off"' : '');
  return '<svg class="lv-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" '
    + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + '<path d="M12 3 3 8l9 5 9-5-9-5z"></path>'
    + `<path${off(1)} d="M3 12.5l9 5 9-5"></path>`
    + `<path${off(2)} d="M3 17l9 5 9-5"></path></svg>`;
}

export function levelBarsSvg(level) {
  const n = levelRank(level) + 1;
  return '<svg class="lv-bars" viewBox="0 0 14 14" aria-hidden="true">'
    + [0, 1, 2].map((i) => `<rect x="${0.5 + i * 4.75}" y="${10 - i * 3.5}" width="3.25" height="${3.5 + i * 3.5}" rx="1"${i < n ? ' class="on"' : ''}></rect>`).join('')
    + '</svg>';
}

export function applyLevel(level, doc) {
  const d = docOf(doc);
  const next = normalizeLevel(level);
  const prev = d.documentElement.dataset.level;
  d.documentElement.dataset.level = next;
  if (prev !== next) {
    const Ev = (d.defaultView && d.defaultView.CustomEvent) || globalThis.CustomEvent;
    d.dispatchEvent(new Ev('worca:level', { detail: { level: next, previous: prev || null } }));
  }
  return next;
}

export function levelCardsHtml(level) {
  const cur = normalizeLevel(level);
  return UI_LEVELS.map((id) => {
    const i = LEVEL_INFO[id];
    const on = id === cur;
    return `<button type="button" class="lv-card" role="radio" data-level-choice="${id}" aria-checked="${on}" tabindex="${on ? 0 : -1}">`
      + `<span class="lv-card-icon">${levelIconSvg(id)}</span>`
      + `<span class="lv-card-text"><span class="lv-card-title">${esc(i.label)}<span class="lv-card-who">${esc(i.who)}</span></span>`
      + `<span class="lv-card-desc">${esc(i.desc)}</span><span class="lv-card-adds">${esc(i.adds)}</span></span>`
      + '<span class="lv-card-radio" aria-hidden="true"></span></button>';
  }).join('');
}

export function levelMenuHtml(level) {
  const cur = normalizeLevel(level);
  return UI_LEVELS.map((id) => `<button type="button" class="menu-item lv-opt" role="menuitemradio" data-level-choice="${id}" aria-checked="${id === cur}">`
    + levelBarsSvg(id)
    + `<span class="lv-opt-name">${esc(LEVEL_INFO[id].label)}</span>`
    + '<svg class="lv-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>'
    + `<span class="lv-opt-desc">${esc(LEVEL_SHORT[id])}</span></button>`).join('');
}

export function createLevelController({ doc, save, onError = null, onClose = null } = {}) {
  const d = docOf(doc);
  const $ = (s) => d.querySelector(s);
  const modal = $('#mode-modal');
  const cards = $('#mode-cards');
  const msg = $('#mode-msg');
  let confirmed = currentLevel(d);
  // Why: Newest pick only: a late answer to an earlier one would undo it.
  let seq = 0;
  let saving = 0;
  let opener = null;

  function paint(level) {
    const lvl = applyLevel(level === undefined ? currentLevel(d) : level, d);
    const info = LEVEL_INFO[lvl];
    for (const b of d.querySelectorAll('[data-mode-open]')) {
      b.setAttribute('aria-label', `Interface mode: ${info.label}. Change how much of Worca is shown`);
      b.title = `${info.label}. Change how much of Worca is shown`;
    }
    const sIcon = $('#modeSettingsIcon'); if (sIcon) sIcon.innerHTML = levelIconSvg(lvl);
    const sName = $('#modeSettingsName'); if (sName) sName.textContent = info.label;
    const sDesc = $('#modeSettingsDesc'); if (sDesc) sDesc.textContent = info.desc;
    const row = $('#acct-lvl .mi-val'); if (row) row.textContent = info.label;
    const side = $('#lvl-menu');
    if (side) {
      if (!side.querySelector('[data-level-choice]')) side.innerHTML = levelMenuHtml(lvl);
      for (const o of side.querySelectorAll('[data-level-choice]')) o.setAttribute('aria-checked', String(o.dataset.levelChoice === lvl));
    }
    if (cards && modal && !modal.classList.contains('hidden')) {
      const had = d.activeElement && d.activeElement.closest && d.activeElement.closest('#mode-cards');
      cards.innerHTML = levelCardsHtml(lvl);
      if (had) { const b = cards.querySelector('[aria-checked="true"]'); if (b) b.focus(); }
    }
  }

  function open(from, { keepMsg = false } = {}) {
    if (!modal) return;
    opener = from || d.activeElement || null;
    if (msg && !keepMsg) { msg.textContent = ''; msg.className = 'hint'; }
    cards.innerHTML = levelCardsHtml(currentLevel(d));
    modal.classList.remove('hidden');
    guard?.opened();
    const b = cards.querySelector('[aria-checked="true"]'); if (b) b.focus();
  }
  function close() {
    if (!modal || modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    if (onClose) onClose();
    const back = (opener && opener.isConnected && opener.offsetParent !== null) ? opener : $('#side-acct');
    if (back && typeof back.focus === 'function') back.focus();
    opener = null;
  }
  const guard = modal ? guardModal(modal, { kind: 'decision', close: () => close() }) : null;

  async function choose(level, { report = true } = {}) {
    if (!isUiLevel(level)) return false;
    const mine = ++seq;
    const previous = confirmed;
    paint(level);
    if (msg) { msg.textContent = ''; msg.className = 'hint'; }
    let out;
    saving += 1;
    try { out = await save(level); } catch (e) { out = { ok: false, error: (e && e.message) || 'network error' }; }
    saving -= 1;
    // Why: Two quick picks can answer out of order; without this the older answer repaints the wrong mode.
    if (mine !== seq) return false;
    if (!out || !out.ok) {
      paint(previous);
      const error = (out && out.error) || 'unknown error';
      if (msg) { msg.textContent = `${failedTitle(error, 'Could not save the mode', 'The mode may not have been saved')}: ${error}`; msg.className = 'hint err'; }
      if (report && onError && (!modal || modal.classList.contains('hidden'))) onError(error);
      return false;
    }
    confirmed = normalizeLevel(out.level || level);
    paint(confirmed);
    return true;
  }

  d.addEventListener('click', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    const card = t.closest('[data-level-choice]');
    if (card) { choose(card.dataset.levelChoice); return; }
    if (t.closest('#mode-done')) { close(); return; }
    const op = t.closest('[data-mode-open], [data-mode-set]');
    if (!op) return;
    if (op.dataset.modeSet) { choose(op.dataset.modeSet); return; }
    open(op);
  });
  d.addEventListener('keydown', (e) => {
    if (!modal || modal.classList.contains('hidden')) return;
    const step = (e.key === 'ArrowDown' || e.key === 'ArrowRight') ? 1 : (e.key === 'ArrowUp' || e.key === 'ArrowLeft') ? -1 : 0;
    if (step && e.target.closest && e.target.closest('#mode-cards')) {
      e.preventDefault();
      const i = UI_LEVELS.indexOf(currentLevel(d));
      choose(UI_LEVELS[(i + step + UI_LEVELS.length) % UI_LEVELS.length]);
      return;
    }
    if (e.key === 'Tab') {
      const stops = [cards.querySelector('[aria-checked="true"]'), $('#mode-done')].filter(Boolean);
      if (!stops.length) return;
      e.preventDefault();
      const at = stops.indexOf(d.activeElement);
      stops[(at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
    }
  }, true);

  return {
    paint,
    open,
    close,
    choose,
    confirm(level) { if (!saving && isUiLevel(level)) { confirmed = level; paint(level); } },
  };
}
