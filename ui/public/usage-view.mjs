import { ringSvg, ringDash, RING_R, INNER_R, MINI_R } from './account-menu.mjs';
import { BUDGET_WARN_AT } from './stats-view.mjs';
import { h as el, svg } from './dom.mjs';
import { clockTime } from '../../src/shared/format.mjs';

const ENGINE_ORDER = ['claude', 'codex', 'gemini'];
const NAMES = Object.freeze({ claude: 'Claude Code', codex: 'Codex', gemini: 'Antigravity' });
const KIND_ORDER = ['session', 'week', 'day'];
const LABELS = Object.freeze({ session: 'Session', week: 'Week', day: 'Day' });
const WARN_PCT = Math.round(BUDGET_WARN_AT * 100);

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

export function liveHarnesses(answer, now) {
  const list = answer && Array.isArray(answer.harnesses) ? answer.harnesses : [];
  const out = [];
  for (const h of list) {
    if (!h || !(h.engine in NAMES) || !Array.isArray(h.windows)) continue;
    const windows = h.windows.filter((w) => w && KIND_ORDER.includes(w.kind) && finite(w.pct) && finite(w.resetsAt) && w.resetsAt > now)
      .map((w) => ({ kind: w.kind, pct: Math.max(0, Math.min(100, Math.round(w.pct))), resetsAt: w.resetsAt }));
    if (windows.length) out.push({ engine: h.engine, observedAt: finite(h.observedAt) ? h.observedAt : null, windows });
  }
  return out;
}

export function usageTone(pct) {
  return pct >= 100 ? 'over' : pct >= WARN_PCT ? 'warn' : 'ok';
}

export function pickTightest(entries) {
  let best = null;
  for (const e of entries || []) {
    if (!best || e.pct > best.pct || (e.pct === best.pct && (e.resetsAt < best.resetsAt
      || (e.resetsAt === best.resetsAt && ENGINE_ORDER.indexOf(e.engine) < ENGINE_ORDER.indexOf(best.engine))))) best = e;
  }
  return best;
}

const slotOf = (engine, w) => (w ? { engine, name: NAMES[engine], kind: w.kind, pct: w.pct, tone: usageTone(w.pct), resetsAt: w.resetsAt } : null);

export function usageModel(answer, { now = Date.now() } = {}) {
  const hs = liveHarnesses(answer, now).sort((a, b) => ENGINE_ORDER.indexOf(a.engine) - ENGINE_ORDER.indexOf(b.engine));
  const sessions = [];
  const longs = [];
  const all = [];
  for (const h of hs) {
    const by = Object.fromEntries(h.windows.map((w) => [w.kind, w]));
    if (by.session) sessions.push(slotOf(h.engine, by.session));
    const long = by.week || by.day;
    if (long) longs.push(slotOf(h.engine, long));
    for (const w of h.windows) all.push(slotOf(h.engine, w));
  }
  return {
    session: pickTightest(sessions),
    long: pickTightest(longs),
    row: pickTightest(all),
    blocks: hs.map((h) => ({ engine: h.engine, name: NAMES[h.engine], observedAt: h.observedAt,
      windows: KIND_ORDER.flatMap((k) => h.windows.filter((w) => w.kind === k))
        .map((w) => ({ kind: w.kind, label: LABELS[w.kind], pct: w.pct, tone: usageTone(w.pct), resetsAt: w.resetsAt })) })),
  };
}

export function pctText(pct) {
  return pct >= 100 ? 'Reached' : `${pct}%`;
}

export function resetText(ms, { now = Date.now(), locale, timeZone } = {}) {
  return finite(ms) ? clockTime(ms, { now, locale, timeZone }) : '';
}

export function asOfText(ms, { locale, timeZone } = {}) {
  return finite(ms) ? clockTime(ms, { locale, timeZone }) : '';
}

export function ringParts(model, opts = {}) {
  return [model && model.session, model && model.long].filter(Boolean)
    .map((s) => `${LABELS[s.kind]} · ${s.name}: ${pctText(s.pct)}, resets ${resetText(s.resetsAt, opts)}`);
}

export function paintUsageRings(btn, model) {
  if (!btn) return;
  for (const [key, slot, cls, r] of [['usageS', model && model.session, '.ring-s .arc', RING_R], ['usageL', model && model.long, '.ring-l .arc', INNER_R]]) {
    btn.dataset[key] = slot ? slot.tone : 'none';
    const arc = btn.querySelector(cls);
    if (!arc) continue;
    if (slot) arc.setAttribute('stroke-dasharray', ringDash(slot.pct / 100, r));
    else arc.removeAttribute('stroke-dasharray');
  }
}

const chevron = (doc) => svg(doc, 'svg', { class: 'mi-chev', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg(doc, 'path', { d: 'M9 6l6 6-6 6' }));

export function paintUsageRow(row, model, { doc = globalThis.document } = {}) {
  if (!row) return;
  const sect = row.closest('.usage-sect');
  const slot = model && model.row;
  row.hidden = !slot;
  if (sect) sect.hidden = !slot;
  if (!slot) { row.removeAttribute('data-tone'); return; }
  row.dataset.tone = slot.tone;
  row.replaceChildren(ringSvg(doc, 'mini-ring', 20, MINI_R, slot.pct / 100), el(doc, 'span', 'mi-lbl', 'Usage'),
    el(doc, 'span', 'mi-val', `${slot.name} ${pctText(slot.pct)}`), chevron(doc));
}

export function renderUsageMenu(menu, model, { doc = globalThis.document, now = Date.now(), locale, timeZone } = {}) {
  if (!menu) return;
  const a = doc.activeElement;
  const focused = a && menu.contains(a) && a.dataset ? { engine: a.dataset.engine, kind: a.dataset.kind } : null;
  const opts = { now, locale, timeZone };
  const head = el(doc, 'div', 'nav-fly-k', 'Limits');
  head.setAttribute('aria-hidden', 'true');
  const parts = [head];
  for (const b of (model && model.blocks) || []) {
    const asOf = asOfText(b.observedAt, opts);
    const group = el(doc, 'div', 'uw-block');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', asOf ? `${b.name}, as of ${asOf}` : b.name);
    group.dataset.engine = b.engine;
    const bh = el(doc, 'div', 'uw-head');
    bh.setAttribute('aria-hidden', 'true');
    bh.append(el(doc, 'span', 'uw-name', b.name), el(doc, 'span', 'uw-asof', asOf ? `as of ${asOf}` : ''));
    group.appendChild(bh);
    for (const w of b.windows) {
      const r = el(doc, 'div', 'menu-item uw-row');
      r.setAttribute('role', 'menuitem');
      r.setAttribute('tabindex', '-1');
      r.title = `Reported by ${b.name}`;
      r.dataset.tone = w.tone;
      r.dataset.engine = b.engine;
      r.dataset.kind = w.kind;
      const when = resetText(w.resetsAt, opts);
      const time = clockTime(w.resetsAt, { locale, timeZone });
      const day = when.slice(0, -time.length).trim();
      const dated = /\d/.test(day);
      const piece = (t) => el(doc, 'span', 'uw-piece', t);
      const reset = el(doc, 'span', dated ? 'uw-reset is-dated' : 'uw-reset');
      reset.append(...(dated ? [piece(`resets ${day}`), ' ', piece(time)] : ['resets ', piece(when)]));
      r.append(ringSvg(doc, 'mini-ring', 20, MINI_R, w.pct / 100), el(doc, 'span', 'uw-kind', w.label),
        el(doc, 'span', 'uw-pct', pctText(w.pct)), reset);
      group.appendChild(r);
    }
    parts.push(group);
  }
  menu.replaceChildren(...parts);
  if (focused) {
    const same = [...menu.querySelectorAll('.uw-row')].find((r) => r.dataset.engine === focused.engine && r.dataset.kind === focused.kind);
    (same || menu.querySelector('.uw-row'))?.focus();
  }
}
