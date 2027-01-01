import { BUDGET_WARN_AT, DEFAULT_FMT, fmtResetAt, periodWord, windowSaved, signedUsd, SAVED_NOTE } from './stats-view.mjs';
import { bareReason, lostAnswer } from './action-errors.mjs';
import { freeDailyRow } from './openrouter-free-view.mjs';
import { button, h, svg } from './dom.mjs';
import { ICONS, iconSvg } from './icons.mjs';
import { levelShows } from './ui-level.mjs';
import { stopAfter } from '../../src/shared/text.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const RING_R = 17.5;
export const INNER_R = 14;
export const MINI_R = 7.5;

const hasLimit = (b) => !!b && typeof b.totalLimitUsd === 'number' && Number.isFinite(b.totalLimitUsd);

export function spendRing(budget) {
  const b = budget || {};
  if (b.blocked) return { ratio: 1, tone: 'over' };
  if (!hasLimit(b)) return null;
  const spent = Number(b.windowSpendUsd) || 0;
  const raw = b.totalLimitUsd > 0 ? spent / b.totalLimitUsd : (spent > 0 ? 1 : 0);
  const ratio = Math.max(0, Math.min(1, raw));
  return { ratio, tone: ratio >= BUDGET_WARN_AT ? 'warn' : '' };
}

export function ringDash(ratio, r) {
  const c = 2 * Math.PI * r;
  const f = Math.max(0, Math.min(1, Number(ratio) || 0));
  return `${(f * c).toFixed(2)} ${c.toFixed(2)}`;
}

export function spendPeriod(b) {
  if (periodWord(b) === 'week') return 'this week';
  const start = Number.isFinite(b && b.windowStartMs), end = Number.isFinite(b && b.windowEndMs);
  const ms = start && end ? (b.windowStartMs + b.windowEndMs) / 2
    : start ? b.windowStartMs : end ? b.windowEndMs - 1 : null;
  return ms == null ? 'this month' : `in ${MONTHS[new Date(ms).getMonth()]}`;
}

export function ringSvg(doc, cls, size, r, ratio) {
  const circle = (part) => svg(doc, 'circle', { class: part, cx: size / 2, cy: size / 2, r, 'stroke-dasharray': part === 'arc' ? ringDash(ratio, r) : null });
  return svg(doc, 'svg', { class: cls, viewBox: `0 0 ${size} ${size}`, 'aria-hidden': 'true' }, circle('trk'), circle('arc'));
}

export function renderSpendCard(budget, { doc = globalThis.document, fmt = DEFAULT_FMT, free = null, now = Date.now() } = {}) {
  const fr = freeDailyRow(free, { now });
  if (!budget && !fr) return null;
  const card = h(doc, 'div', 'mcard spend-card');
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', 'Spend');
  if (budget) {
    const b = budget;
    const ring = spendRing(b);
    const limit = hasLimit(b);
    const saved = limit ? null : windowSaved(b);
    const title = `Spend ${spendPeriod(b)}`;
    const resets = fmtResetAt(b.windowEndMs);
    card.setAttribute('aria-label', title);
    card.dataset.spend = ring ? (ring.tone || 'ok') : 'none';
    card.title = `Estimated spend this ${periodWord(b)}: ${fmt.usd4(b.windowSpendUsd)}` +
      (limit ? ` of ${fmt.usd(b.totalLimitUsd)}` : '') +
      ` · resets ${resets}${stopAfter(resets)} Claude Code client-side estimate (total_cost_usd), not authoritative billing` +
      (saved != null ? `. Saved this ${periodWord(b)}: ${signedUsd(fmt, saved)} (${SAVED_NOTE})` : '');
    const head = h(doc, 'div', 'mc-head');
    if (ring) head.appendChild(ringSvg(doc, 'mini-ring', 20, MINI_R, ring.ratio));
    head.appendChild(h(doc, 'span', 'mc-title', title));
    const go = h(doc, 'button', b.blocked ? 'btn btn-sm btn-primary mc-btn' : 'btn btn-sm mc-btn', b.blocked ? 'Raise limit' : 'Details');
    go.type = 'button';
    go.setAttribute('role', 'menuitem');
    go.dataset.nav = b.blocked ? 'settings' : 'stats';
    if (b.blocked) go.dataset.hash = 'settings/runs/budget';
    head.appendChild(go);
    card.appendChild(head);
    const dl = h(doc, 'dl', 'mc-rows');
    const row = (k, v, tone = '') => { dl.appendChild(h(doc, 'dt', '', k)); dl.appendChild(h(doc, 'dd', tone, v)); };
    if (limit) {
      row('Limit', fmt.usd(b.totalLimitUsd));
      row('Spent', fmt.usd(b.windowSpendUsd), ring.tone);
    } else {
      row('Spent', fmt.usd(b.windowSpendUsd));
      if (saved != null) row('Saved', signedUsd(fmt, saved), saved >= 0 ? 'pos' : '');
    }
    card.appendChild(dl);
    if (b.blocked) card.appendChild(h(doc, 'p', 'mc-note', `New runs are blocked until ${resets}${stopAfter(resets)}`));
  }
  if (fr) {
    const btn = button(doc, null, { cls: 'mi menu-item mc-free', title: fr.title,
      data: { nav: 'models', hash: 'models/providers/openrouter', tone: fr.tone || null } });
    btn.setAttribute('role', 'menuitem');
    btn.appendChild(h(doc, 'span', 'mi-lbl', 'Free requests today'));
    btn.appendChild(h(doc, 'span', 'mi-val', fr.text));
    card.appendChild(btn);
  }
  return card;
}

const graphemes = (s) => (typeof Intl.Segmenter === 'function'
  ? Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s), (x) => x.segment)
  : Array.from(s));

export function personInitials(name, { cutAt = true } = {}) {
  const trimmed = String(name || '').trim();
  const base = cutAt ? trimmed.split('@')[0] : trimmed;
  const parts = base.split(/[\s._-]+/).filter(Boolean);
  const letters = parts.slice(0, 2).map((w) => graphemes(w).find((g) => /^[\p{L}\p{N}]/u.test(g))).filter(Boolean);
  if (letters.length) return letters.join('').toUpperCase();
  return graphemes(trimmed)[0] || '?';
}

const VIA = Object.freeze({ access: 'via Cloudflare Access', header: 'via your sign-in proxy' });

export function describeAccount(who, cornerName = '') {
  const raw = who && typeof who.name === 'string' ? who.name.trim() : '';
  const name = raw && raw !== 'local' ? raw : '';
  const short = name.split('@')[0] || name;
  if (cornerName && (who?.source === 'local' || who?.source === 'operator')) {
    return { kind: 'named', name: cornerName, short: cornerName, initials: personInitials(cornerName, { cutAt: false }), via: '' };
  }
  if (name && who.shared === true) {
    if (cornerName) return { kind: 'shared', name, short: cornerName, initials: personInitials(cornerName, { cutAt: false }), via: VIA[who.source] || '' };
    return { kind: 'shared', name, short, initials: personInitials(name), via: VIA[who.source] || '' };
  }
  if (name && who.shared === false && who.source === 'operator') return { kind: 'operator', name, short, initials: personInitials(name), via: '' };
  return { kind: 'local', name: '', short: 'Profile', initials: 'P', via: '' };
}

const MENU_WHAT = 'spend, away mode, interface mode and settings';
const MENU_WHAT_USAGE = 'spend, usage, away mode, interface mode and settings';

function limitPhrase(b) {
  return b && b.blocked ? 'new runs blocked' : '';
}

export function accountLabel(acct, { away = false, budget = null, usageParts = [] } = {}) {
  const usage = (usageParts || []).filter(Boolean).join('; ');
  const extra = [away ? 'away' : '', limitPhrase(budget), usage].filter(Boolean).join(' · ');
  const tail = extra ? ` · ${extra}` : '';
  const signedIn = acct.kind === 'shared' && acct.short !== acct.name.split('@')[0] && acct.short !== acct.name ? `${acct.short} (${acct.name})` : '';
  const who = acct.kind === 'local' ? 'Profile' : signedIn || acct.name;
  const what = usage ? MENU_WHAT_USAGE : MENU_WHAT;
  return {
    label: `${who}${tail}: ${what}`,
    title: acct.kind === 'local' ? `Profile: ${what}${tail}` : `${signedIn || acct.name}${tail}`,
  };
}

function paintAvatar(ava, acct) {
  ava.removeAttribute('data-worca-level');
  if (ava.firstElementChild) ava.replaceChildren();
  if (ava.textContent !== acct.initials) ava.textContent = acct.initials;
}

export function paintAccountCorner(btn, acct, { budget = null, away = false, usageParts = [] } = {}) {
  if (!btn) return;
  btn.dataset.account = acct.kind;
  btn.removeAttribute('data-spend');
  btn.dataset.presence = away ? 'away' : 'here';
  const dot = btn.querySelector('.acct-dot');
  if (dot && !dot.firstChild) dot.innerHTML = iconSvg('stepped-out', 8);
  const ava = btn.querySelector('.acct-ava');
  if (ava) paintAvatar(ava, acct);
  const name = btn.querySelector('.acct-name');
  if (name) name.textContent = acct.short;
  const { label, title } = accountLabel(acct, { away, budget, usageParts });
  btn.setAttribute('aria-label', label);
  btn.title = title;
}

export function paintIdentityCard(card, acct) {
  if (!card) return;
  const shared = acct.kind === 'shared';
  card.hidden = !shared;
  const name = card.querySelector('.id-name');
  if (name) name.textContent = shared ? acct.name : '';
  const via = card.querySelector('.id-via');
  if (via) via.textContent = shared ? acct.via : '';
}

const AWAY_ICON_PATHS = Object.freeze([...ICONS['stepped-out'].matchAll(/\bd="([^"]+)"/g)].map((m) => m[1]));

export function paintAppearanceIcon(svg) {
  if (!svg || svg.firstChild) return;
  const doc = svg.ownerDocument;
  const parsed = new doc.defaultView.DOMParser().parseFromString(`<svg xmlns="${SVG_NS}">${ICONS.appearance}</svg>`, 'image/svg+xml');
  svg.replaceChildren(...[...parsed.documentElement.childNodes].map((node) => doc.importNode(node, true)));
}

export function paintAwayRow(btn, row, { busy = false, err = '' } = {}) {
  if (!btn || !row) return;
  btn.dataset.state = row.state;
  btn.dataset.status = row.status;
  btn.setAttribute('aria-checked', String(row.state === 'away'));
  const ic = btn.querySelector('.mi-ic');
  if (ic && !ic.firstChild) {
    const doc = btn.ownerDocument;
    ic.replaceChildren(...AWAY_ICON_PATHS.map((d) => svg(doc, 'path', { d })));
  }
  const hint = btn.querySelector('.mi-hint');
  if (hint) hint.textContent = row.hint;
  const tip = err ? `${row.tip} (${lostAnswer(err) ? `It may not have changed: ${bareReason(err)}` : `Could not change it: ${err}`})` : row.tip;
  btn.title = tip;
  btn.setAttribute('aria-description', tip);
  if (row.disabled || busy) btn.setAttribute('aria-disabled', 'true');
  else btn.removeAttribute('aria-disabled');
}

export function paintAcctPages(doc, { level, flagOn = () => false } = {}) {
  const sect = doc.getElementById('acct-pages');
  if (!sect) return;
  const shows = (g) => (!!g.dataset.levelKeep || levelShows(level, g.dataset.minLevel || 'simple'))
    && String(g.dataset.flag || '').split(/\s+/).filter(Boolean).every((k) => flagOn(k));
  const hide = ![...sect.querySelectorAll('.msub')].some(shows);
  if (sect.hidden !== hide) sect.hidden = hide;
}
