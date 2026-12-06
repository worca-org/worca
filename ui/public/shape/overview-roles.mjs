// ui/public/shape/overview-roles.mjs — the Overview card's Requirements row (Shaper slice 6, R-ux-2): one button per
// role that holds a requirement, plus the asking role, each with a status dot, the role's icon, its name, exactly one
// badge and "{b} of {m}". Pressing a role narrows the runs table to the runs that build its requirements
// (group-page.mjs) and brings its narrowed line into view (revealNarrowLine). Every badge, dot, count and narrowed lead comes from here; the card and the page only paint them.
// The roles and their names are the Requirements tab's (feature-view.mjs ledgerEntries), so `ux` reads "Design".
import { ledgerEntries, markOpen } from './feature-view.mjs';
import { runStatus } from '../../../src/shared/shape/run-status.mjs';
import { CONFIRM_ROLES, perspectiveOfRole } from '../../../src/shared/shape/feature-record.mjs';
import { ROLE_ICONS, NO_ROLE_ICON } from '../chat/role-picker.mjs';
import { paintStatusDot } from '../status-dot.mjs';
import { icon } from '../icons.mjs';
import { criteriaCount } from '../../../src/shared/shape/stored-words.mjs';

/** The badges, in precedence order: a role reads the first that matches. */
export const ROLE_BADGES = Object.freeze(['your mark', 'asks', 'building', 'done', 'shaping', 'supports']);

const RELEASE = Object.freeze({ key: 'release', label: 'Release' });
const ROLES = Object.freeze([...CONFIRM_ROLES, RELEASE]);
// D5: a run's status mark (run-status.mjs runStatus, the run rows' own) as the one word the role badge uses (the
// narrowed rows read their own row's word, slice 14). No ui module reads req-status.mjs (R-arch-8 of small runs D3), so the marks map to the same words its runWord
// gives: done is built, a live run is building, an open ask or a failed run is waiting for you, a run that has not
// started waits. A run with no mark: paused reads building (the mock's map), stopped or missed waits for you. A held stop
// answer or a held resume waits on another run, so it reads waits (runWord reads it as being built or paused).
const MARK_WORD = Object.freeze({ done: 'built', live: 'building', ask: 'waiting for you', failed: 'waiting for you', after: 'waits', ring: 'waits', faint: 'waits' });
const UNMARKED = Object.freeze({ paused: 'building', stopped: 'waiting for you', missed: 'waiting for you' });
const BUSY = new Set(['building', 'waiting for you']);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** D5: a slice's word: built, building, waiting for you or waits. */
export function runWordOf(slice) {
  const s = slice || {};
  const { mark } = runStatus({ slice: s });
  return (mark && MARK_WORD[mark]) || UNMARKED[s.state] || 'waits';
}

const slicesOf = (f) => (Array.isArray(f.slices) ? f.slices.filter((s) => s && Number.isInteger(s.index)) : []);
const idsOf = (s) => (s.requirements && Array.isArray(s.requirements.ids) ? s.requirements.ids : []);

/** D5: a feature that holds no criteria at all (none owned by a run, none confirmed by a person). Read from the raw lists,
 *  not from ledgerEntries, which keeps only the entries marked `shown` (set with the flag on). */
export function noCriteriaOf(feature) {
  const sr = feature && feature.ship && feature.ship.smallRuns;
  return !!sr && !(sr.owned ?? []).length && !(sr.confirmed ?? []).length;
}

/**
 * The roles of the Requirements row: the asking role first (a CONFIRM_ROLES key), then the Requirements tab's order,
 * only roles that hold an entry plus the asking role. [] without a small-runs ledger. Pure.
 * Slice 12 (H9): `criteria` (live flag AND a marked feature) counts criteria; `count` is the count's tooltip.
 * @returns {Array<{ key, label, perspective, badge, dot, built, total, name, count }>}
 */
export function overviewRolesOf(feature, { asking = null, criteria = false } = {}) {
  if (!feature || !feature.ship || !feature.ship.smallRuns || noCriteriaOf(feature)) return [];
  const entries = ledgerEntries(feature);
  const slices = slicesOf(feature);
  const started = slices.some((s) => runWordOf(s) !== 'waits');
  const open = markOpen(feature);
  const ask = CONFIRM_ROLES.some((r) => r.key === asking) ? asking : null;
  const listed = ROLES.filter((r) => r.key === ask || entries.some((x) => x.role === r.key));
  const ordered = [...listed.filter((r) => r.key === ask), ...listed.filter((r) => r.key !== ask)];
  return ordered.map(({ key, label }) => {
    const rows = entries.filter((x) => x.role === key);
    const ids = new Set(rows.map((x) => x.e.id));
    const total = rows.length;
    const built = rows.filter((x) => x.e.shown.mark === 'check').length;
    const mark = open && rows.some((x) => !x.owned && (x.e.state === 'waiting' || x.e.state === 'needs-reason'));
    const building = slices.some((s) => idsOf(s).some((id) => ids.has(id)) && BUSY.has(runWordOf(s)));
    const done = total > 0 && built === total;
    const badge = mark ? 'your mark' : key === ask ? 'asks' : building ? 'building' : done ? 'done' : !started ? 'shaping' : 'supports';
    const dot = mark || building ? 'peach' : done ? 'green' : 'grey';
    const count = criteria ? `${built} of ${total} ${total === 1 ? 'criterion' : 'criteria'} built` : `${built} of ${total} requirements built`;
    return { key, label, perspective: key === RELEASE.key ? null : perspectiveOfRole(key), badge, dot, built, total,
      name: `${label}, ${badge}, ${count}`, count };
  });
}

/** D7, D8, slice 14 (R-po-5): the runs that build a role's requirements (their positions, in run order) and each
 *  one's lead: "R-ux-1, R-ux-2" (ids in agreed order), or in plain wording "2 requirements". A lead holds no state
 *  word: the row reads its own word after it (run-status-card.mjs renderMemberRows). Pure. */
export function narrowedRunsOf(feature, roleKey, { plain = false, criteria = false } = {}) {
  const positions = [];
  const leads = new Map();
  if (!feature || !feature.ship || !feature.ship.smallRuns) return { positions, leads };
  const ids = ledgerEntries(feature).filter((x) => x.role === roleKey).map((x) => x.e.id);
  for (const s of [...slicesOf(feature)].sort((a, b) => a.index - b.index)) {
    const own = new Set(idsOf(s));
    const mine = ids.filter((id) => own.has(id));
    if (!mine.length) continue;
    positions.push(s.index);
    leads.set(s.index, plain ? criteriaCount(mine.length, criteria) : mine.join(', '));
  }
  return { positions, leads };
}

/** The narrowed line: "Design · 2 runs", "Design · 1 run". */
export const narrowLine = (label, n) => `${label} · ${plural(n, 'run')}`;

const DOCK_CLEARANCE = 96;   // --ask-dock-clearance (shell/self-hosted.css) when the style holds no px value

function reducedMotion(win) {
  try { return typeof win.matchMedia === 'function' && !!win.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

/** R-po-2: whether the line shows between the sticky bar and the chat dock, inside the page's scroller and the window.
 *  Geometry that cannot be read counts as in view. */
function lineInView(root, line, win) {
  try {
    const r = line.getBoundingClientRect();
    const pane = root.closest('.group-screen-detail')?.getBoundingClientRect();
    const top = Math.max(pane ? pane.top : 0, 0);
    const bottom = Math.min(pane ? pane.bottom : win.innerHeight, win.innerHeight);
    const bar = root.querySelector('.gpage-bar')?.getBoundingClientRect();
    const raw = String(win.getComputedStyle(root).getPropertyValue('--ask-dock-clearance') || '').trim();
    const clearance = /^-?\d+(?:\.\d+)?px$/.test(raw) ? parseFloat(raw) : DOCK_CLEARANCE;
    return r.top >= (bar ? bar.bottom : top) && r.bottom <= bottom - clearance;
  } catch { return true; }
}

/** Brings `wrap` to the top of the page's own scroller, under its scroll margin (the sticky bar). Never
 *  scrollIntoView: that also scrolls every ancestor that hides its overflow (the app's shell), which a person cannot
 *  scroll back. */
function scrollPageTo(root, wrap, win) {
  const pane = root.closest('.group-screen-detail');
  const margin = parseFloat(win.getComputedStyle(wrap).scrollMarginTop) || 0;
  const top = wrap.getBoundingClientRect().top - (pane ? pane.getBoundingClientRect().top : 0) - margin;
  (pane || win).scrollBy({ top, behavior: reducedMotion(win) ? 'auto' : 'smooth' });
}

/** R-po-2: after a press that narrows, bring the narrowed line into view (scrolling the page, so the list follows) only
 *  when it is out of view, then move the focus to it without scrolling. Returns 'scrolled', 'focused' or null when
 *  there is no line. Never throws. */
export function revealNarrowLine(root, win) {
  if (!root || !win) return null;
  const wrap = root.querySelector('.gpage-narrow');
  const line = wrap?.querySelector('.gpage-narrow-line');
  if (!line || !line.isConnected) return null;
  let got = 'focused';
  if (!lineInView(root, line, win)) {
    got = 'scrolled';
    try { scrollPageTo(root, wrap, win); } catch { /* the focus still moves */ }
  }
  try { line.focus({ preventScroll: true }); } catch { /* nothing to focus */ }
  return got;
}

/** The Requirements row's buttons (D13, D14): dot, icon, name, the one badge chip and "{b} of {m}". */
export function renderOverviewRoles(doc, roles) {
  const span = (cls, text) => { const e = doc.createElement('span'); e.className = cls; e.textContent = text; return e; };
  const host = doc.createElement('div');
  host.className = 'ov-roles';
  for (const r of roles) {
    const b = doc.createElement('button');
    b.className = 'ov-role row-btn';
    b.type = 'button';
    b.dataset.role = r.key;
    b.setAttribute('aria-pressed', 'false');
    b.setAttribute('aria-label', r.name);
    const dot = doc.createElement('span');
    paintStatusDot(dot, { dot: r.dot, state: r.badge });
    b.append(dot, icon(doc, ROLE_ICONS[r.perspective] || NO_ROLE_ICON, 14), span('ov-role-name', r.label), span('badge', r.badge),
      span('ov-role-count', `${r.built} of ${r.total}`));
    b.lastChild.title = r.count || `${r.built} of ${r.total} requirements built`;   // slice 10 (D14): a cut count keeps its tooltip
    host.append(b);
  }
  return host;
}

/** Set each role button's aria-pressed in place (`key` the pressed role, or null); nothing else changes. */
export function paintRolePressed(host, key) {
  if (!host) return;
  for (const b of host.querySelectorAll('button.ov-role')) {
    const v = String(b.dataset.role === key);
    if (b.getAttribute('aria-pressed') !== v) b.setAttribute('aria-pressed', v);
  }
}
