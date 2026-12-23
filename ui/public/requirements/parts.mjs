// ui/public/requirements/parts.mjs — what the Requirements page, its cards and its dialogs draw with: elements and icons, prices,
// ages and states in words, a file's label, a menu button, and the small rules more than one of them reads.
import { jsonFetch } from '../http.mjs';
import { ATTACH_BINARY, ATTACH_TEXT_EXT, extOf, bytesToBase64 } from '../attach-files.mjs';
import { STATE, READY_CHECKS, RUN_LIVE, readyText } from '../feature-pull/labels.mjs';
import { otherHarnessPrivacy } from '../requirements-model.mjs';
import { engineLabel } from '../../../src/shared/engine-switch.mjs';
import { fmtUsd } from '../../../src/shared/format.mjs';
import { plural } from '../../../src/shared/text.mjs';

export const SECTIONS = [['goal', 'Goal'], ['actors', 'Actors'], ['flow', 'Main flow'], ['edgeCases', 'Edge cases'],
  ['rules', 'Business rules'], ['outOfScope', 'Out of scope'], ['openQuestions', 'Open questions']];
export const MAX_ROUNDS = 6;
export const REASON_MAX = 500;   // a reason for a start or an export before Ready
/** An area as the page names it: "<belongsTo>: <name>" for one added from a code look. */
export const areaLabel = (a) => (a.belongsTo ? `${a.belongsTo}: ${a.name}` : a.name);

export function h(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'hidden') node.hidden = !!v;
    else if (k === 'disabled') node.disabled = !!v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid);
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
// The page's icons (24px grid, drawn in currentColor; the colour comes from style.css).
export const ICONS = Object.freeze({
  pencil: [['path', { d: 'M4 20h4L19 9l-4-4L4 16v4z' }], ['path', { d: 'M13.5 6.5l4 4' }]],
  plus: [['path', { d: 'M12 5v14M5 12h14' }]],
  remove: [['path', { d: 'M7 7l10 10M17 7L7 17' }]],
  check: [['path', { d: 'M5 12.5l4.5 4.5L19 7.5' }]],
  circle: [['circle', { cx: 12, cy: 12, r: 7.5 }]],
  dots: [['circle', { cx: 5, cy: 12, r: 1.6 }], ['circle', { cx: 12, cy: 12, r: 1.6 }], ['circle', { cx: 19, cy: 12, r: 1.6 }]],
  ask: [['path', { d: 'M5 4.5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-6.5L8 21v-3.5H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z' }],
    ['path', { d: 'M9.9 9.1a2.2 2.2 0 1 1 3.2 2c-.7.4-1.1.9-1.1 1.6' }], ['path', { d: 'M12 15v.01' }]],
  warn: [['path', { d: 'M12 3l9.5 17h-19L12 3z' }], ['path', { d: 'M12 10v4.5M12 17.5v.01' }]],
  // the drop zone's clip, a file chip's page and picture, the privacy note's i
  clip: [['path', { d: 'M21 12.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l9.2-9.2a3.7 3.7 0 0 1 5.2 5.2l-9.2 9.2a1.8 1.8 0 0 1-2.6-2.6l8.5-8.5' }]],
  file: [['path', { d: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z' }], ['path', { d: 'M14 3v5h5' }]],
  image: [['rect', { x: 3.5, y: 4.5, width: 17, height: 15, rx: 2 }], ['circle', { cx: 9, cy: 10, r: 1.6 }], ['path', { d: 'M20.5 16l-5-5-8.5 8.5' }]],
  info: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 8h.01M11 12h1v5h1' }]],
});
/** An inline SVG icon; decorative (aria-hidden) unless `label` names it (role=img). */
export function icon(shapes, { size = 16, label = null, width = 2, fill = 'none', stroke = 'currentColor' } = {}) {
  const set = (el, attrs) => { for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v)); return el; };
  const svg = set(document.createElementNS(SVG_NS, 'svg'), { width: size, height: size, viewBox: '0 0 24 24', fill, stroke,
    'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  if (label) set(svg, { role: 'img', 'aria-label': label }); else svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of shapes) svg.append(set(document.createElementNS(SVG_NS, tag), attrs));
  return svg;
}

export const api = (method, url, body, signal) => jsonFetch(method, url, body, { signal });

export const usd = (n) => fmtUsd(n, { empty: '$0.00', round: 'fixed' });
/** "$0.05–0.12"; a high end under a cent leaves nothing to span, so it stands alone. */
export const usdSpan = (lo, hi) => (hi < 0.01 ? usd(hi) : `${usd(lo)}–${usd(hi).slice(1)}`);
/** How old `iso` is, in words: "today", "yesterday", "<n> days", "<n> weeks" (up to 8), "<n> months";
 *  by calendar day in local time; '' for something that is not a date. */
export function age(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const day = (ms) => { const d = new Date(ms); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000; };
  const days = Math.max(0, Math.round(day(now) - day(t)));
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days`;
  if (days < 61) return `${Math.floor(days / 7)} weeks`;
  return `${Math.max(2, Math.floor(days / 30.44))} months`;
}
/** A brief's age as the pages say it: "made today", "made yesterday", "<age> old". */
export function ageOld(iso) {
  const a = age(iso);
  return a === 'today' || a === 'yesterday' ? `made ${a}` : a ? `${a} old` : 'made';
}

export const KIND_TITLE = Object.freeze({ text: 'Text', image: 'Image', binary: 'PDF', file: 'File' });
export const READ_RANGE = '$0.05–0.20';   // a read's cost before any read has been made
/** A picked file's label before upload: an extension off Ask's lists is a "File" (the server decides text or generic). */
export const nameTitle = (name) => { const e = extOf(name); return ATTACH_TEXT_EXT.includes(e) || ATTACH_BINARY[e] ? KIND_TITLE[kindOfName(name)] : KIND_TITLE.file; };
export const kindOfName = (name) => { const m = ATTACH_BINARY[extOf(name)]; return m ? (m.startsWith('image/') ? 'image' : 'binary') : 'text'; };
export const encodeFile = async (file) => ({ name: file.name, dataBase64: bytesToBase64(new Uint8Array(await file.arrayBuffer())) });
/** "$0.05", "$0.05–0.12", or READ_RANGE while none of the kinds has an estimate. */
export function readRange(kinds, estimates) {
  const known = [...new Set(kinds)].map((k) => estimates && estimates[k]).filter((x) => typeof x === 'number');
  if (!known.length) return READ_RANGE;
  const lo = Math.min(...known);
  const hi = Math.max(...known);
  return lo === hi ? usd(lo) : usdSpan(lo, hi);
}
/** The privacy note, naming the interview model. Claude keeps its exact words; another harness says who gets the files and
 *  what is skipped. `interview` is a feature's { label, model, engine? } or the list's { default: { engine, label, model } }. */
export const privacyNote = (interview, id = null) => {
  const i = interview && interview.default ? interview.default : interview;
  const name = (i && (i.label || i.model)) || 'the interview model';
  const words = i && i.engine && i.engine !== 'claude' ? otherHarnessPrivacy(name, engineLabel(i.engine))
    : `Worca sends each file to ${name} to read it. Text is checked for keys and passwords first; images and PDFs go as they are.`;
  return h('p', { class: 'hint req-files-privacy', id }, icon(ICONS.info, { size: 14 }), h('span', { text: words }));
};
/** A refusal line of the files' amber alert, the file's name in bold. */
export function refusalLine(message) {
  const m = /^(.+?) (was not added: .*)$/.exec(message);
  return h('span', { class: 'req-file-refusal' }, ...(m ? [h('b', { text: m[1] }), ` ${m[2]}`] : [message]));
}

export const scopeId = (s) => `${s.scopeType}:${s.scopeKey}`;
export const briefPath = (scopeType, scopeKey) => `brief/${scopeType}/${encodeURIComponent(scopeKey)}`;
export const briefApi = (s) => `/api/requirements/${briefPath(s.scopeType, s.scopeKey)}`;
export const sentence = (s) => { const t = String(s || '').replace(/[_-]+/g, ' ').trim(); return t ? t[0].toUpperCase() + t.slice(1) : ''; };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A moment as the thread says it: "9 Nov, 14:02", in local time; '' for something that is not a date. */
export function when(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
/** The first sentence of a look's summary, at most 200 characters. */
export function firstSentence(s) {
  const text = String(s || '').trim();
  const at = text.indexOf('. ');
  const one = at >= 0 ? text.slice(0, at + 1) : text;
  return one.length > 200 ? `${one.slice(0, 199).trimEnd()}…` : one;
}

const badge = (state) => h('span', { class: `badge ${STATE[state]?.cls || ''}`.trim(), text: STATE[state]?.label || state });
const runColour = (status) => (RUN_LIVE.includes(status) ? 'peach' : status === 'done' ? 'green'
  : status === 'error' || status === 'stopped' ? 'red' : '');
/** The latest run as a pill: peach while it runs (its phase as the text), amber while it waits for the person
 *  (a question or the Auto confirmation), green done, red error / stopped. */
export function runPill(run) {
  const status = run && run.status;
  if (run && run.waiting === true) return h('span', { class: 'pill-run req-run amber' }, h('span', { class: 'pdot' }), 'Waiting for you');
  const text = (RUN_LIVE.includes(status) && run.phase ? sentence(run.phase) : sentence(status)) || 'Started';
  return h('span', { class: `pill-run req-run ${runColour(status)}`.trim() }, h('span', { class: 'pdot' }), text);
}
// A list row carries `latestRun`; the feature page has its starts, newest first, each with its run.
const latestRunOf = (f) => (f.latestRun !== undefined ? f.latestRun : (f.starts && f.starts[0] && f.starts[0].run) || null);
export const stateMark = (f) => (f.state === 'started' ? runPill(latestRunOf(f)) : badge(f.state));
/** The line under a row's title, by state; `need` when it asks something of the person. */
export function rowMeta(f) {
  const run = f.latestRun;
  switch (f.state) {
    case 'your_turn': {
      const k = Number.isInteger(f.pendingCount) && f.pendingCount > 0 ? `${plural(f.pendingCount, 'question')} for you` : 'Your turn';
      return { text: `Round ${Math.min(Number(f.rounds) || 1, MAX_ROUNDS)} of ${MAX_ROUNDS} · ${k}`, need: true };
    }
    case 'decide': {
      const n = Number(f.openAssumptions) || 0;
      return { text: `Interview done · ${readyText({ ready: Number(f.ready) || 0 })}${n > 0 ? ` · ${plural(n, 'assumption')} to decide` : ''}`, need: true };
    }
    case 'ready': return { text: readyText({ ready: READY_CHECKS }) };
    case 'started': {
      // the interview goes on after a start: questions waiting are said here too
      const k = Number.isInteger(f.pendingCount) && f.pendingCount > 0 ? f.pendingCount : 0;
      const waits = !!(run && run.waiting === true);
      const runText = waits ? ' · run waiting for you'
        : run && run.status ? ` · run ${run.status}${run.phase ? ` · ${sentence(run.phase)}` : ''}` : '';
      return { text: `Started${runText}${k ? ` · ${plural(k, 'question')} for you` : ''}`, need: k > 0 || waits };
    }
    case 'looking': return { text: 'Worca is doing the code look…' };
    case 'thinking': return { text: 'Worca is thinking…' };
    default: return null;
  }
}
export const isWorking = (f) => !!f.busy || f.status === 'looking' || f.status === 'thinking';
// Worca is working, or the feature is archived: nothing on the page may be changed.
export const isLocked = (f) => isWorking(f) || f.status === 'archived';
// The goal's success measure, as the spec card shows it (and Feature chat's goal card).
export const measureText = (measure) => `Measure: ${measure}`;
export const sectionTitle = (key) => (SECTIONS.find(([k]) => k === key) || [key, sentence(key)])[1];
// The checks that fail: the server's keys (NOT_READY) looked up in the readiness, else every failing one.
export function failingChecks(f, keys = null) {
  const checks = (f.readiness && f.readiness.checks) || [];
  if (!keys) return checks.filter((c) => !c.ok);
  return keys.map((k) => checks.find((c) => c.key === k) || { key: k, ok: false, label: sentence(k), hint: '' });
}

// A small icon button (`req-ico`); `req-sect-edit` marks it as one of the edits the lock disables.
export const icoBtn = (name, label, onclick, { disabled = false, cls = 'req-sect-edit', ...rest } = {}) => h('button',
  { type: 'button', class: `req-ico${cls ? ` ${cls}` : ''}`, 'aria-label': label, title: label, disabled, onclick, ...rest }, icon(ICONS[name], { size: 15 }));
/** A ticket URL is a link only when it is http(s) (the server keeps only those; this guards the page as well). */
export const webHref = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) ? u.trim() : null);
/** What the feature's answer says about its tracker, and the ticket it is linked to. */
export const xOf = (f) => (f && f.export) || null;
export const linkOf = (f) => (xOf(f) && xOf(f).link) || null;
// A file Start would refuse cannot be switched on, and says why in Start's words.
export const unsendable = (a) => a.sendable === false;
export const cannotGo = (name) => `${name} cannot go with the run: Worca could not open the stored file. Replace it, or leave it out of the run.`;

// The models and prices behind the pickers (GET /models), asked for each time a dialog opens; null when they cannot be read.
export const loadCatalog = () => api('GET', '/api/requirements/models')
  .then((c) => (c && Array.isArray(c.harnesses) && c.harnesses.length && Array.isArray(c.models) ? c : null), () => null);
export const estimateFor = (step) => (c) => api('GET', `/api/requirements/estimates?engine=${encodeURIComponent(c.engine)}&model=${encodeURIComponent(c.model)}${step ? `&step=${step}` : ''}`);

// Each item has a data-ui, so a live repaint keeps the focus on it inside the open menu.
export const menuItem = (label, onclick, { disabled = false, ui: key = null, needsGit = false } = {}) => h('button', { type: 'button', role: 'menuitem', class: 'menu-item req-menu-item', 'data-ui': key, 'data-needs-git': needsGit, disabled, onclick }, label);
/** The page's menus. Which one is open is the page's to keep (`openKey`, `setOpenKey`): a live repaint draws it open again. */
export function createMenus({ host, openKey, setOpenKey }) {
  // A menu button (the ⋯ header menu's pattern, .hd-more-wrap / .hd-menu, in upstream's one .menu box): the trigger toggles a role=menu
  // list; a choice, Escape (focus back on the trigger) or a press outside closes it. The open one is kept
  // by the page, so a live repaint does not shut it. `note` (a visible line under the open list, outside role="menu",
  // which holds only items) floats with the list in one box, shown and hidden with it; an aria-disabled item does nothing.
  function menu(key, trigger, items, note = null) {
    const on = openKey() === key;
    const list = h('div', { class: 'menu hd-menu req-menu-list', role: 'menu', hidden: !on }, ...items);
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', on ? 'true' : 'false');
    trigger.addEventListener('click', () => setMenu(openKey() === key ? null : key));
    list.addEventListener('click', (e) => {
      const item = e.target.closest('[role="menuitem"]');
      if (item && item.getAttribute('aria-disabled') !== 'true') setMenu(null);
    }, true);
    const pop = note ? h('div', { class: 'req-export-menupop', 'data-menu-pop': '', hidden: !on }, list, note) : list;
    const wrap = h('div', { class: 'hd-more-wrap req-menu', 'data-menu': key }, trigger, pop);
    wrap.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || openKey() !== key) return;
      e.preventDefault(); e.stopPropagation();
      setMenu(null);
      trigger.focus();
    });
    return wrap;
  }
  function setMenu(key) {
    setOpenKey(key);
    for (const w of host.querySelectorAll('[data-menu]')) {
      const on = w.getAttribute('data-menu') === key;
      w.querySelector('[role="menu"]').hidden = !on;
      const pop = w.querySelector('[data-menu-pop]');
      if (pop) pop.hidden = !on;
      w.querySelector('[aria-haspopup]').setAttribute('aria-expanded', on ? 'true' : 'false');
    }
  }
  return { menu, setMenu };
}
