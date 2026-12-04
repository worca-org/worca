// ui/public/group-page.mjs — the group page (runs redesign spec §3.4, §3.5): today's Feature page as the group page,
// and the page for user groups and Run-after chains. Same head as the run page (run 3): the bar (crumbs, the one
// primary action, Stop, ⋯) · title + kind · the card (status block, facts block, inline question) · tabs Runs ·
// Overview · Decisions · Logs. Pure DOM; app.js owns the data (runs-list.mjs groupRow) and binds every dep. Classes
// use `gpage-`: group-picker.mjs owns `gp-`.
import { paintRunStatus, syncActions, renderMemberRows, groupShipLine, groupBarShows, memberStatusText } from './run-status-card.mjs';
import { fmtUsd } from './graph/run-decor.mjs';
import { groupKindWord, pageModel, paintCrumbs, buildFacts, setFactText, factRow, syncFacts, GROUP_FACTS, featureShipHref } from './run-page-head.mjs';
import { isNeedsYouHold } from '../../src/shared/shape/ship-ledger.mjs';
import { detailOf } from '../../src/shared/shape/next-step.mjs';
import { icon } from './icons.mjs';
import { groupHead } from './run-head.mjs';
import { sequenceStopHead, sequenceStopLine } from '../../src/shared/run-sequence-words.mjs';
import { answerFieldOpen } from './shape/step-card.mjs';
import { needYouText } from './shape/feature-card.mjs';
import { bindRunLinks } from './run-links.mjs';
import { showOrderOffered, renderRunOrderMap, markRunOrderMap } from './shape/run-order-map.mjs';
import { watchCardWidth } from './shape/card-width.mjs';
import { renderFeatureCost } from './shape/feature-cost.mjs';
import { paintStopList, openStopKey } from './shape/stop-list.mjs';
import { paintNextMain } from './shape/next-step-main.mjs';
import { OVERVIEW_LABELS, overviewCardModel, paintOverviewCard } from './shape/overview-card.mjs';
import { narrowedRunsOf, narrowLine, paintRolePressed, revealNarrowLine } from './shape/overview-roles.mjs';
import { verifierRunRow, fixCause } from './shape/verifier-mark.mjs';
import { verifierRunRowOf, fixCauseText } from '../../src/shared/shape/verifier.mjs';
import { describeWorkingRun } from '../../src/shared/shape/working-run.mjs';
import { criteriaOn } from './shape/effort-word.mjs';
import { criteriaWords } from '../../src/shared/shape/stored-words.mjs';

export const GROUP_TABS = Object.freeze([['runs', 'Runs'], ['overview', 'Overview'], ['decisions', 'Decisions'], ['logs', 'Logs']]);
const el = (doc, tag, cls, text = '') => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
// Slice 3: replace a host's children only when their HTML changed. The last HTML is kept in a JS property, never in
// the DOM. Contract: the member table (renderMemberRows) and the Logs items carry no listeners, so a kept node acts
// as a new one would. A row that gains a listener or other non-HTML state breaks that contract: bind it on the host.
// A focused link in a replaced host moves to its successor: the link of the same class and href in the same row.
function keepUnchanged(host, kids) {
  const sig = kids.map((k) => k.outerHTML).join('');
  if (host.__sig === sig) return;
  host.__sig = sig;
  const a = host.ownerDocument.activeElement;
  const at = (n) => [n.className, n.getAttribute('href'), n.closest('[data-key]')?.dataset.key].join('\n');
  const was = a && a !== host && host.contains(a) && a.matches('a[href]') ? at(a) : null;
  host.replaceChildren(...kids);
  if (was) [...host.querySelectorAll('a[href]')].find((n) => at(n) === was)?.focus();
}

/** The page skeleton, built once per host. */
export function buildGroupPage(doc) {
  const root = el(doc, 'div', 'gpage');
  // Run 3 (D13): the run page's bar — Back (slide layout) or the crumbs (split), then the primary action, Stop, ⋯.
  const bar = el(doc, 'div', 'gpage-bar rd-bar');
  const back = el(doc, 'a', 'btn btn-sm btn-quiet btn-icon gpage-back');
  back.append(icon(doc, 'chevron-left', 16));            // slice 2: the run page's 28px Back
  back.setAttribute('href', '#runs');
  back.setAttribute('aria-label', 'Back to Runs');
  back.title = 'Back to Runs';
  const crumbs = el(doc, 'nav', 'rd-crumbs');
  crumbs.setAttribute('aria-label', 'Breadcrumb');
  crumbs.hidden = true;
  const stop = el(doc, 'button', 'btn btn-danger gpage-stop', 'Stop');
  stop.type = 'button';
  stop.hidden = true;
  stop.addEventListener('click', () => { if (root.__onAction) root.__onAction('stop', stop); });
  const more = el(doc, 'button', 'btn btn-quiet btn-icon gpage-more');
  more.type = 'button';
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', 'false');
  more.setAttribute('aria-label', 'More for this group');
  more.title = 'More for this group';
  more.append(icon(doc, 'more', 16));
  more.addEventListener('click', () => { if (root.__onMore) root.__onMore(more); });
  bar.append(back, crumbs, el(doc, 'span', 'gpage-spacer'), el(doc, 'span', 'gpage-actions'), stop, more);
  const head = el(doc, 'header', 'gpage-head');
  const titleRow = el(doc, 'div', 'rd-title-row');
  titleRow.append(el(doc, 'h1', 'gpage-title rd-page-title'), el(doc, 'span', 'kind-chip'));
  head.append(titleRow);
  const card = el(doc, 'section', 'gpage-card rd-sheet');
  const q = el(doc, 'div', 'gpage-question');
  q.hidden = true;
  // One ship flow (D11): the run page's head — the status line, then the head actions with the one PR slot.
  const sheetHead = el(doc, 'div', 'rd-sheet-head');
  const acts = el(doc, 'div', 'rd-head-acts');
  const slot = el(doc, 'span', 'rd-pr-slot');
  slot.hidden = true;
  slot.setAttribute('data-needs-git', '');
  acts.append(slot);
  sheetHead.append(el(doc, 'div', 'run-status'), acts);
  card.append(sheetHead, buildFacts(doc, GROUP_FACTS), q);
  const tabs = el(doc, 'nav', 'gpage-tabs rd-tabs tabs');
  tabs.setAttribute('role', 'tablist');
  const panels = [];
  for (const [id, label] of GROUP_TABS) {
    const t = el(doc, 'button', 'rd-tab tab', label);
    t.type = 'button';
    t.setAttribute('role', 'tab');
    t.dataset.tab = id;
    tabs.append(t);
    const p = el(doc, 'div', 'gpage-panel');
    p.dataset.tab = id;
    p.setAttribute('role', 'tabpanel');
    panels.push(p);
  }
  const runsHost = el(doc, 'div', 'gpage-runs');
  // s8 (D5): the link marks listen on the host, never on the rows. R-ux-6: the open run order map follows them.
  runsHost.__links = bindRunLinks(runsHost, { onShow: (run) => markRunOrderMap(root.querySelector('.gpage-order .rom'), run) });
  panels[0].append(runsHost, el(doc, 'p', 'gpage-ship'));
  panels[1].append(el(doc, 'div', 'gpage-overview'));
  panels[2].append(el(doc, 'div', 'gpage-decisions'));
  panels[3].append(el(doc, 'ul', 'gpage-logs'));
  root.append(bar, head, card, tabs, ...panels);
  tabs.addEventListener('click', (e) => { const t = e.target.closest('.rd-tab'); if (t && root.__onTab) root.__onTab(t.dataset.tab); });
  return root;
}

/** Shaper small runs D3 (D7): the Requirements tab, after Runs, only while it applies. It is created and removed in the
 *  DOM (never only hidden), so a page without it keeps dev's four tabs. GROUP_TABS stays dev's. */
export function syncRequirementsTab(root, on) {
  const tab = root.querySelector('.gpage-tabs .rd-tab[data-tab="requirements"]');
  const panel = root.querySelector('.gpage-panel[data-tab="requirements"]');
  if (!on) { tab?.remove(); panel?.remove(); return; }
  const doc = root.ownerDocument;
  // Slice 12 (H2): the tab exists only for a marked feature, so the gate is the live flag; its id stays `requirements`.
  const name = criteriaWords(criteriaOn(doc, true)).name;
  if (tab && panel) { if (tab.textContent !== name) tab.textContent = name; return; }
  const t = el(doc, 'button', 'rd-tab tab', name);
  t.type = 'button';
  t.setAttribute('role', 'tab');
  t.dataset.tab = 'requirements';
  root.querySelector('.gpage-tabs .rd-tab[data-tab="runs"]').after(t);
  const p = el(doc, 'div', 'gpage-panel');
  p.dataset.tab = 'requirements';
  p.setAttribute('role', 'tabpanel');
  p.append(el(doc, 'div', 'gpage-requirements'));
  root.querySelector('.gpage-panel[data-tab="runs"]').after(p);
}

const tabButton = (doc, id, label) => {
  const t = el(doc, 'button', 'rd-tab tab', label);
  t.type = 'button';
  t.setAttribute('role', 'tab');
  t.dataset.tab = id;
  return t;
};
const tabPanel = (doc, id) => {
  const p = el(doc, 'div', 'gpage-panel');
  p.dataset.tab = id;
  p.setAttribute('role', 'tabpanel');
  return p;
};
const setLabel = (t, text) => { if (t && t.textContent !== text) t.textContent = text; };

/** Feature page slice 6 (D2, D3): a marked feature's tabs Overview · Requirements · Decisions · Cost · Log, only while
 *  it applies. Nodes are created and removed, never only hidden. On: the old Overview tab goes, its `.gpage-overview`
 *  node (moved, never rebuilt) is the Requirements panel's first child, a Cost tab and panel follow Decisions, Logs reads
 *  "Log" and its panel gains the step-log part; R-po-1: the first tab (id `runs`) reads "Overview" and the status card
 *  is its panel's first child. Off restores the skeleton buildGroupPage draws. Idempotent. */
export function syncFeatureLayout(root, on) {
  const doc = root.ownerDocument;
  const q = (sel) => root.querySelector(sel);
  const overview = q('.gpage-overview');
  const card = q('.gpage-card');
  const runsTab = q('.gpage-tabs .rd-tab[data-tab="runs"]');
  const runsPanel = q('.gpage-panel[data-tab="runs"]');
  const logsTab = q('.gpage-tabs .rd-tab[data-tab="logs"]');
  const logsPanel = q('.gpage-panel[data-tab="logs"]');
  if (on) {
    syncRequirementsTab(root, true);
    const reqPanel = q('.gpage-panel[data-tab="requirements"]');
    if (reqPanel.firstElementChild !== overview) reqPanel.prepend(overview);
    q('.gpage-tabs .rd-tab[data-tab="overview"]')?.remove();
    q('.gpage-panel[data-tab="overview"]')?.remove();
    if (!q('.gpage-tabs .rd-tab[data-tab="cost"]')) q('.gpage-tabs .rd-tab[data-tab="decisions"]').after(tabButton(doc, 'cost', 'Cost'));
    if (!q('.gpage-panel[data-tab="cost"]')) q('.gpage-panel[data-tab="decisions"]').after(tabPanel(doc, 'cost'));
    setLabel(logsTab, 'Log');
    if (!logsPanel.querySelector(':scope > .gpage-steplog')) logsPanel.append(el(doc, 'div', 'gpage-steplog'));
    // R-po-1 (A1, A2): the first tab reads Overview and opens with the status card (moved, never rebuilt).
    setLabel(runsTab, 'Overview');
    if (card.parentElement !== runsPanel || runsPanel.firstElementChild !== card) keepFocus(card, () => runsPanel.prepend(card));
    return;
  }
  setLabel(runsTab, 'Runs');
  if (card.parentElement !== root) keepFocus(card, () => q('.gpage-tabs').before(card));
  if (!q('.gpage-panel[data-tab="overview"]')) {
    q('.gpage-tabs .rd-tab[data-tab="runs"]').after(tabButton(doc, 'overview', 'Overview'));
    const p = tabPanel(doc, 'overview');
    q('.gpage-panel[data-tab="runs"]').after(p);
    p.append(overview);
  }
  syncRequirementsTab(root, false);
  q('.gpage-tabs .rd-tab[data-tab="cost"]')?.remove();
  q('.gpage-panel[data-tab="cost"]')?.remove();
  logsPanel.querySelector(':scope > .gpage-steplog')?.remove();
  setLabel(logsTab, 'Logs');
  const list = logsPanel.querySelector(':scope > ul.gpage-logs');
  if (list.hidden) list.hidden = false;
}

/** R-po-1 (D3): run `move`, then refocus what had the focus inside `node` (a reparent blurs it in Chromium). */
function keepFocus(node, move) {
  const a = node.ownerDocument.activeElement;
  const had = a && a !== node && node.contains(a) ? a : null;
  move();
  if (had) had.focus({ preventScroll: true });
}

/** R-po-1 (D12): the status card, reachable from every tab. When it sits in a hidden panel (the feature layout on
 *  another tab), the Overview tab (id `runs`) is selected in place and `__onTab('runs')` lets the hash follow. */
export function showCard(root) {
  const card = root.querySelector('.gpage-card');
  const panel = card.closest('.gpage-panel');
  if (!panel || !panel.hidden) return card;
  for (const t of root.querySelectorAll('.gpage-tabs .rd-tab')) {
    t.setAttribute('aria-selected', String(t.dataset.tab === 'runs'));
    t.classList.toggle('active', t.dataset.tab === 'runs');
  }
  for (const p of root.querySelectorAll('.gpage-panel')) p.hidden = p.dataset.tab !== 'runs';
  if (root.__onTab) root.__onTab('runs');
  return card;
}

/** R-po-1 (D4): put `node` first in `panel`, right after an in-panel status card when there is one. A no-op when it is
 *  already there, so a repaint moves nothing. With no card in the panel (flag off) it is today's prepend. */
function placeTop(panel, node) {
  const anchor = panel.querySelector(':scope > .gpage-card');
  if (anchor) { if (anchor.nextElementSibling !== node) anchor.after(node); return; }
  if (panel.firstElementChild !== node) panel.prepend(node);
}

// Small runs slice 10 (D9): the one readable line under Show order; only the drawing itself is aria-hidden.
const ORDER_HINT = 'A run sits to the right of every run it builds on. While a run is held back, only the links holding it are drawn; once none is, every link is drawn faint.';
let orderIds = 0;

/** Slice 12 (D9): the Runs tab's stop list, the Chat card's component (stop-list.mjs), the panel's first child (after the
 *  status card in the feature layout). It is made only once a line is listed, then kept (painted empty and hidden), and
 *  put back on top when Show order places itself. */
function syncStopList(root, lines, stopDeps) {
  const panel = root.querySelector('.gpage-panel[data-tab="runs"]');
  let list = panel.querySelector(':scope > ol.chat-rc-stops');
  if (!list && !lines.length) return;
  if (!list) {
    list = el(root.ownerDocument, 'ol', 'chat-rc-stops');
    list.setAttribute('aria-label', 'Open stops');
  }
  placeTop(panel, list);
  paintStopList(root.ownerDocument, list, lines, stopDeps);
}

/** Slice 10 (D4, D6, D7): "Show order" on the Runs tab, the run order drawing behind a toggle. Idempotent: the node
 *  exists only while showOrderOffered(slices) (created and removed, never only hidden, so other pages keep dev's DOM).
 *  The open state lives on the root (`root.__order = { gid, open, slices, width, plain, words }`); a missing state or
 *  another `gid` reads as closed. The button is built once and never replaced, so focus survives every repaint.
 *  Item B: `opts.plain` and `opts.words` (run number → its row's word) name the points; the block's measured width
 *  (kept on the node, so another feature on the same page fits too) sets the drawing's spacing. */
export function syncShowOrder(root, slices, gid, opts = {}) {
  const panel = root.querySelector('.gpage-panel[data-tab="runs"]');
  const node = panel.querySelector(':scope > .gpage-order');
  if (!slices || !showOrderOffered(slices)) {
    delete root.__order;
    if (!node) return;
    const a = root.ownerDocument.activeElement;
    const had = !!a && node.contains(a);
    node.remove();
    if (had) root.querySelector('.gpage-tabs .rd-tab[data-tab="runs"]')?.focus();
    return;
  }
  if (!root.__order || root.__order.gid !== gid) root.__order = { gid, open: false, slices };
  Object.assign(root.__order, { slices, plain: opts.plain === true, words: opts.words instanceof Map ? opts.words : null });
  paintShowOrder(root, node || buildShowOrder(root, panel));
}

function buildShowOrder(root, panel) {
  const doc = root.ownerDocument;
  const node = el(doc, 'div', 'gpage-order');
  const bar = el(doc, 'div', 'gpage-order-bar');
  const body = el(doc, 'div', 'gpage-order-body');
  body.id = `gpage-order-${(orderIds += 1)}`;
  body.hidden = true;
  const t = el(doc, 'button', 'btn btn-sm btn-quiet gpage-order-toggle');   // the run page's Show route control
  t.type = 'button';
  t.setAttribute('aria-controls', body.id);
  t.append(el(doc, 'span'), icon(doc, 'chevron-down', 12));
  t.addEventListener('click', () => {
    if (!root.__order) return;
    root.__order.open = !root.__order.open;
    paintShowOrder(root, node);
  });
  bar.append(t);
  node.append(bar, body);
  placeTop(panel, node);
  // Item B: the drawing fits the block's width; an unchanged width repaints nothing.
  watchCardWidth(doc, node, (w) => {
    if (w === node.__width) return;
    node.__width = w;
    if (root.__order) paintShowOrder(root, node);
  });
  return node;
}

function paintShowOrder(root, node) {
  const doc = root.ownerDocument;
  const { open, slices, plain, words } = root.__order;
  const t = node.querySelector('.gpage-order-toggle');
  t.setAttribute('aria-expanded', String(open));
  t.firstElementChild.textContent = open ? 'Hide order' : 'Show order';
  const chevron = icon(doc, open ? 'chevron-up' : 'chevron-down', 12);
  if (t.lastElementChild.outerHTML !== chevron.outerHTML) t.lastElementChild.replaceWith(chevron);
  const body = node.querySelector('.gpage-order-body');
  body.hidden = !open;
  keepUnchanged(body, [el(doc, 'p', 'gpage-order-hint', ORDER_HINT), ...(open ? [renderRunOrderMap(doc, slices, { width: node.__width, plain, words })] : [])]);
  // R-ux-6 (D10): a rebuilt or newly opened map shows the rows' pointed or kept run. The marks live only in the DOM,
  // never in body.__sig, so they force no rebuild.
  if (open) markRunOrderMap(body.querySelector('.rom'), root.querySelector('.gpage-runs')?.__links?.shown() ?? null);
}

/** Slice 6 (D11): the narrowed line's host, right before the runs table, in the feature layout only (created and
 *  removed, so other pages keep dev's DOM). Its span is a polite live region that is never hidden: empty while nothing
 *  is narrowed. "Show all" exists only while narrowed. */
function syncNarrow(root, on) {
  const runsHost = root.querySelector('.gpage-runs');
  let wrap = root.querySelector('.gpage-narrow');
  if (!on) { wrap?.remove(); return null; }
  if (!wrap) {
    const doc = root.ownerDocument;
    wrap = el(doc, 'div', 'gpage-narrow');
    const line = el(doc, 'span', 'gpage-narrow-line');
    line.setAttribute('aria-live', 'polite');
    line.setAttribute('tabindex', '-1');   // R-po-2: a press moves the focus here (revealNarrowLine)
    wrap.append(line);
    wrap.addEventListener('click', (e) => {
      if (!e.target.closest('.gpage-narrow-all') || !root.__roleFilter) return;
      const { role } = root.__roleFilter;
      setRoleFilter(root, null);
      [...root.querySelectorAll('.gpage-card > .gpage-labels button.ov-role')].find((b) => b.dataset.role === role)?.focus({ preventScroll: true });
    });
  }
  if (runsHost.previousElementSibling !== wrap) runsHost.before(wrap);
  return wrap;
}

/** Slice 6 (D10, D12): a press on a role button narrows the runs to that role; a press on the pressed role clears it.
 *  Bound once on the card; the buttons themselves carry no listener, so a rebuild needs no rebinding. */
function bindRolePress(root, card) {
  if (card.__rolePress) return;
  card.__rolePress = true;
  card.addEventListener('click', (e) => {
    const b = e.target.closest('button.ov-role');
    if (!b || !card.contains(b) || !root.__runsPart) return;
    const f = root.__roleFilter;
    const next = f && f.role === b.dataset.role ? null : b.dataset.role;
    setRoleFilter(root, next);
    if (next) revealNarrowLine(root, root.ownerDocument.defaultView);   // R-po-2: only a press that narrows moves the page
  });
}

function setRoleFilter(root, role) {
  if (role) root.__roleFilter = { gid: root.__runsPart.row.groupId, role };
  else delete root.__roleFilter;
  paintRunsPart(root);
  paintRolePressed(root.querySelector('.gpage-card > .gpage-labels'), role);
}

/** Item B: run number → the word its unnarrowed row shows: `status(mb).word` when a string, else `shortState(mb)`,
 *  else dev's status text, the order renderMemberRows reads. */
function rowWords(row, view) {
  const words = new Map();
  for (const mb of row.members || []) {
    const st = typeof view.status === 'function' ? view.status(mb) : null;
    const said = st && typeof st.word === 'string' ? st.word : typeof view.shortState === 'function' ? view.shortState(mb) : null;
    words.set(mb.position, typeof said === 'string' ? said : memberStatusText(mb.model));
  }
  return words;
}

/** Slice 6 (D8, D10): Show order, the runs table and the Ship line, from the last paint's view. With a role filter in
 *  the feature layout, the line names the role and its runs, Show order gives way, the table lists only the role's runs
 *  (each led by its ids, then its own word; none with 0 runs) and the Ship line is hidden. */
function paintRunsPart(root) {
  const doc = root.ownerDocument;
  const { view, row } = root.__runsPart;
  const layout = !!view.requirements;
  // Slice 10 (D4): Show order, above the rows. Item B: each point says the word its row shows (as renderMemberRows reads it).
  syncShowOrder(root, view.order || null, row.groupId, { plain: view.plain === true, words: view.order ? rowWords(row, view) : null });
  const wrap = syncNarrow(root, layout);
  const f = layout ? root.__roleFilter : null;
  const narrowed = f ? narrowedRunsOf(view.feature, f.role, { plain: view.plain === true, criteria: criteriaOn(root.ownerDocument, !!view.feature?.ship?.smallRuns) }) : null;
  const order = root.querySelector('.gpage-panel[data-tab="runs"] > .gpage-order');
  if (order && order.hidden !== !!f) order.hidden = !!f;
  if (wrap) {
    wrap.classList.toggle('is-on', !!f);
    const line = wrap.querySelector('.gpage-narrow-line');
    let all = wrap.querySelector(':scope > .gpage-narrow-all');
    if (f) {
      const label = (root.__roleLabels && root.__roleLabels.get(f.role)) || f.role;
      const text = narrowLine(label, narrowed.positions.length);
      if (line.textContent !== text) line.replaceChildren(el(doc, 'b', '', label), doc.createTextNode(text.slice(label.length)));
      if (!all) {
        all = el(doc, 'button', 'btn btn-sm btn-quiet gpage-narrow-all', 'Show all');
        all.type = 'button';
        wrap.append(all);
      }
    } else {
      if (line.firstChild) line.replaceChildren();
      all?.remove();
    }
  }
  const runsHost = root.querySelector('.gpage-runs');
  const shown = f ? { ...row, planning: null, members: (row.members || []).filter((mb) => narrowed.positions.includes(mb.position)) } : row;
  // Slice 14 (R-po-5): a narrowed row keeps the whole table's own word and mark and only adds the role's lead.
  const status = f && view.status
    ? (mb) => { const st = view.status(mb); return { ...(st || {}), mark: st ? st.mark : null, lead: narrowed.leads.get(mb.position) }; }
    : f ? (mb) => ({ mark: null, word: null, lead: narrowed.leads.get(mb.position) }) : view.status;
  const hide = !!f && !narrowed.positions.length;
  if (runsHost.hidden !== hide) runsHost.hidden = hide;
  // Slice 14 (G3): the Verifier row after the runs (never a member, so never counted), not while a role narrows.
  const verify = layout && !f && view.feature ? view.feature.verify : null;
  const chk = verify && verify.pipelineId ? (row.checks || []).find((c) => c.pipelineId === verify.pipelineId) : null;
  const vr = verify ? verifierRunRowOf(verify, { runStatus: chk ? chk.state : null, smallRuns: true }) : null;
  // Slice 11 of the small runs (D7, D8): a fix run's cause after its title; a table narrowed to a role says it plainly
  // (its row already leads with the ids).
  const plain = !!f || view.plain === true;
  const causeOf = (mb) => { const t = fixCauseText(mb.slice?.cause, { plain }); return t ? fixCause(doc, t) : null; };
  const suffix = layout ? { suffix: causeOf } : {};
  runsHost.__links.repaint(row.groupId, () => {
    const ol = view.shortState || status
      ? renderMemberRows(doc, shown, { oneLine: true, shortState: view.shortState || null,
        ...(status ? { status, buildsOn: (mb) => mb.slice?.buildsOn ?? null, working: true } : {}), ...suffix }) : renderMemberRows(doc, shown, suffix);
    if (vr) ol.append(verifierRunRow(doc, vr, { href: chk && chk.href ? chk.href : `#feature/${encodeURIComponent(view.feature.id)}` }));
    return keepUnchanged(runsHost, [ol]);
  });
  const line = f ? '' : groupShipLine(row, { stackedOnly: !!view.stackedOnly, ...(typeof view.hasChat === 'boolean' ? { hasChat: view.hasChat } : {}) });
  const ship = root.querySelector('.gpage-ship');
  ship.textContent = line;
  ship.hidden = !line;
}

/** One ship flow (D11): a group's Create PR and View PR(s) live on the status line (docs/design-system.md
 *  "Placement"), never in the bar, for features, chains and user groups alike. */
export function headerActions(m) {
  return { ...m, actions: m.actions.filter((a) => a !== 'open-pr' && a !== 'ship') };
}

/** The group's distinct PRs in merge order, closed ones left out (prMenuItems' item shape). The group's own PR (a
 *  feature shipped as one) comes last unless a member already carries it. A PR several members share (a chain's One PR)
 *  belongs to the last of them: its head is that run's branch, so Fix conflicts and Watch PR act on it. */
export function groupPrList(row) {
  const seen = new Map();
  const out = [];
  const add = (pr, mb) => {
    if (!pr || !pr.url || pr.id === 'closed' || pr.inBase) return;
    const owner = { key: (mb && mb.pipelineId) || '', name: mb ? `Run ${mb.position}` : '', position: mb ? mb.position : null,
      pipelineId: (mb && mb.pipelineId) || null };
    if (seen.has(pr.url)) { if (mb) Object.assign(seen.get(pr.url), owner); return; }
    const item = { ...owner, number: pr.number, url: pr.url, open: pr.id !== 'merged', merged: pr.id === 'merged',
      conflicts: pr.id === 'conflicts' };
    seen.set(pr.url, item);
    out.push(item);
  };
  for (const mb of row.members || []) add(mb.model && mb.model.pr, mb);
  add(row.model && row.model.pr, null);
  return out;
}

/** Shaper slice 4 (D8, D20): the Overview card's label rows and "Where the work is", right after the status head, only
 *  in the feature layout (created and removed, never only hidden, so other pages keep dev's DOM). Slice 10 (D7): so is
 *  the one runs bar, the last child of the status block. */
function ensureOverviewParts(root, card, on) {
  bindRolePress(root, card);
  const labels = card.querySelector(':scope > .gpage-labels');
  const route = card.querySelector(':scope > .gpage-route');
  const tiles = card.querySelector(':scope > .gpage-tiles');
  const status = card.querySelector('.run-status');
  const runsBar = status.querySelector(':scope > .gpage-runs-bar');
  if (!on) {
    if (!labels && !route && !tiles && !runsBar) return;
    labels?.remove();
    route?.remove();
    tiles?.remove();
    runsBar?.remove();
    return;
  }
  const doc = card.ownerDocument;
  if (!runsBar) {
    const bar = el(doc, 'div', 'run-prog-chain gpage-runs-bar');
    bar.hidden = true;
    status.append(bar);
  }
  if (labels && route && tiles) return;
  if (!labels || !route) {
    const kv = labels || buildFacts(doc, OVERVIEW_LABELS);
    kv.classList.add('gpage-labels');
    const host = route || el(doc, 'div', 'rd-route gpage-route');
    host.hidden = true;
    card.querySelector(':scope > .rd-sheet-head').after(kv, host);
  }
  // Slice 5 (D6): the tile row's host, right after the facts block. Never .rd-facts, which the run page's painter owns.
  if (!tiles) card.querySelector(':scope > .rd-kv:not(.gpage-labels)').after(el(doc, 'div', 'gpage-tiles'));
}

/** Slice 10 (D6): a copy of the status model with neither the chain bar nor the current run's stage bar (`pm` and its
 *  `current` keep their identity). */
const barless = (m) => ({ ...m, progress: null, current: m.current ? { ...m.current, progress: null } : m.current });

/** Shaper slice 4 (D4): in the feature layout the status head holds no button: the PR slot and the head buttons are
 *  emptied and hidden (the Pull request row of "Where the work is" stands for the slot). */
function clearHead(acts, slot) {
  // One next step (D12): the head's main is kept, so its focus survives; paintNextHead paints or removes it.
  for (const c of [...acts.children]) if (c !== slot && !c.matches('[data-act="next-main"], p.run-status-err')) c.remove();
  slot.replaceChildren();
  slot.hidden = true;
  delete slot.dataset.sig;
  delete slot.dataset.state;
  delete acts.dataset.sig;
  acts.hidden = true;
}


/** One next step (D6, D7): the feature layout's status head says the feature's next step (`view.next`, the reader's
 *  wording) and holds its one main, hidden while a stop is open below it (an opened stop line, a mounted stop question,
 *  the re-plan's Split). While that Split is mounted, the head's detail is the card's own title. */
function paintNextHead(root, view, pm, deps) {
  const next = view.next || null;
  const status = root.querySelector('.gpage-card .run-status');
  const acts = root.querySelector('.gpage-card .rd-head-acts');
  const question = root.querySelector('.gpage-question');
  const list = root.querySelector('.gpage-panel[data-tab="runs"] > ol.chat-rc-stops');
  const asked = !question.hidden;
  // The Overview card decides whether the current run's bar shows (paintOverviewCard); a repaint here keeps that.
  const bar = status.querySelector('.run-status-bar');
  const barHidden = bar ? bar.hidden : null;
  const stopOpen = (list && openStopKey(list) !== null) || ('stop' in question.dataset && asked) || (!!next && next.key === 'replan' && asked);
  if (pm.prUnknown && next && next.word === 'Ready to ship') {
    paintRunStatus(status, pm, { hold: true });   // a run's PR status is unknown: the group model's words, never the step's
  } else if (next && (next.kind === 'stop' || next.kind === 'ship')) {
    const split = next.key === 'replan' && asked && question.dataset.stopTitle ? detailOf(question.dataset.stopTitle) : null;
    paintRunStatus(status, { ...pm, state: next.word === 'Ready to ship' ? 'ready' : 'needs-you', word: next.word, line: split || next.detail || '',
      lineSaysState: false }, { hold: true });
  } else if (next && next.kind === 'paused') {
    paintRunStatus(status, { ...pm, state: 'paused', word: 'Paused' }, { hold: true });
  } else if (next && next.state && !next.main) {
    // Slice 22 (D5): a re-planning or closed feature says its step's own words, never the group model's stopped run.
    paintRunStatus(status, { ...pm, state: next.state, word: next.word, line: next.detail, lineSaysState: false }, { hold: true });
  } else if (view.feature?.verify?.state === 'verifying' && !stopOpen) {
    // Slice 11 of the small runs (D12): while the Verifier checks, the head says so (a stop open below says it). Slice 9
    // (D2): the one checking line, with the round and the fix runs it follows (working-run.mjs).
    const v = view.feature.verify;
    const line = describeWorkingRun({ verifierRound: Number.isInteger(v.round) && v.round > 0 ? v.round : 1, fixRuns: v.fixRuns }).line;
    paintRunStatus(status, { ...pm, line, lineSaysState: false }, { hold: true });
  }
  if (bar && bar.hidden !== barHidden) bar.hidden = barHidden;
  const btn = paintNextMain(acts, next, { hidden: stopOpen, onPress: deps.onNextMain });
  acts.hidden = !btn;
}

/** Slice 7 (D7): the need count, the neutral kind chip after the kind chip; created on a non-zero count, removed at zero. */
function paintNeed(kindEl, text) {
  let chip = kindEl.parentElement.querySelector(':scope > .kind-chip[data-need]');
  if (!text) { if (chip) chip.remove(); return; }
  if (!chip) {
    chip = kindEl.ownerDocument.createElement('span');
    chip.className = 'kind-chip';
    chip.dataset.need = '';
    kindEl.after(chip);
  }
  if (chip.textContent !== text) chip.textContent = text;
}

/**
 * Paint (idempotent). `view`: { row (groupRow output), project, tab, overview:boolean, logs:boolean, labels: [] (the
 * members' labels), unmarked?: number (a feature's unmarked requirements: its Create PR is locked), stackedOnly?: boolean (a small-runs
 * feature: the ship line never offers One), hasChat?: boolean (Shaper slice 7: false for a marked feature with no chat), requirements?: boolean (D3: a marked feature with the flag on), shortState?:
 * (member) → string|null (small runs: one-line member rows with the card's short words), status?: (member) →
 * {word, mark}|null (small runs s4: runStatus's word and mark for each row, renderMemberRows' `status`), ship?: {n, blocked, reason}|null
 * (small runs: the ledger the head's Create N PRs follows), stateLine?: string|null (small runs slice 7: the feature's state
 * line, featureStateLine, in place of the model's line), needCount?: number (slice 7: the stop lines, the head's chip),
 * order?: object[]|null (slice 10: a marked feature's featureView slices; the Runs tab offers Show order from them),
 * cost?: featureCostModel output, expert?: boolean (slice 6, in the feature layout only: the Cost
 * tab's table and whether the Log tab's Open logs rows show), next?: the reader's wording of featureView's `next` (slice
 * 11, in the feature layout only: the status head's word, detail and one main), stops?: stopLinesOf output
 * (slice 12, in the feature layout only: the Runs tab's stop list) }.
 * `deps`: { onAction(id, btn), onTab(tab), onMore(anchor), mountQuestion(slot, member|null), plainQuestion?(slot) (outside the
 * feature layout: true while the just-mounted slot draws a plain run's form, so the bar draws no Answer), answerLabel?(), resumeLabel?() (slice 11: the footer
 * Resume's text, '' for the plain word), mountOverview(host),
 * mountDecisions(host, row), mountRequirements?(host, row) → Node|null (D3, while `view.requirements`), logsHref(member),
 * labelChip(doc, label), paintHead?(acts, slot, head), mountStepLog?(host, row) (slice 6: the Log tab's step log),
 * onNextMain?(step, btn) (slice 11: the head's main, next-step-main.mjs), stopDeps? (slice 12: paintStopList's deps for the Runs tab's stop list) } — mountOverview gets `{ shipFirst: true }` on the layout's Requirements tab.
 * paintHead paints
 * groupHead's head (Create PR, View PR ▾, View PRs ▾) into the card head; without it the slot stays hidden.
 */
export function paintGroupPage(root, view, deps) {
  const doc = root.ownerDocument;
  const { row } = view;
  const m = row.model;
  root.__onTab = deps.onTab;
  root.__onAction = deps.onAction;
  root.__onMore = deps.onMore || null;
  // Slice 6 (D6, D7): in the feature layout, Log is offered at every level and Cost exists. R-po-1 (D5): the old
  // Overview address opens the first tab, which reads Overview there. The tab is resolved first: the status line reads it (D15).
  const layout = !!view.requirements;
  const offered = (id) => (layout ? id !== 'overview'
    : (id !== 'overview' || !!view.overview) && (id !== 'logs' || !!view.logs) && id !== 'requirements' && id !== 'cost');
  const want = layout && view.tab === 'overview' ? 'runs' : view.tab;
  const tab = (GROUP_TABS.some(([id]) => id === want) || want === 'requirements' || want === 'cost') && offered(want) ? want : 'runs';
  const title = root.querySelector('.gpage-title');
  title.textContent = row.title;
  title.title = row.title;   // D13: the heading is one line cut with "…"; the full title is the tooltip
  root.querySelector('.gpage-head .kind-chip').textContent = groupKindWord(row);   // run 3 (D7): the group's kind
  paintCrumbs(root.querySelector('.gpage-bar .rd-crumbs'), [{ label: 'Runs', href: '#runs' }, { label: row.title }]);
  // Small runs slice 7 (D9): a marked feature's state line says which runs work and which goes next. Shaper slice 7
  // (D7): a confirmation hold wins over it, and in the feature layout its reason links to the Ship card.
  const confirm = isNeedsYouHold(m.hold);   // slice 9: the notes hold links to the Ship card too
  // Plan 04 C10: a stopped run sequence says its stop as the notice does: "{head}. {line}".
  const stopLine = row.stop ? `${sequenceStopHead(row.stop)}. ${sequenceStopLine(row.stop.waiting)}` : '';
  const shown = stopLine ? { ...pageModel(m), line: stopLine, lineSaysState: false }
    : view.stateLine && !confirm ? { ...pageModel(m), line: view.stateLine, lineSaysState: false } : pageModel(m);
  paintNeed(root.querySelector('.gpage-head .kind-chip'), needYouText(view.needCount || 0));
  // Small runs: a disabled Create N PRs says why on the page, not only in its tooltip. A held group's line already does,
  // and so does the tab with the Ship card (Requirements in the feature layout, else Overview).
  const why = view.ship && view.ship.blocked && m.state === 'ready' && !m.hold && tab !== (layout ? 'requirements' : 'overview') ? view.ship.reason : '';
  const pm = why ? { ...shown, line: `${shown.line} · ${why}` } : shown;
  // Slice 10 (D6): in the feature layout the status head draws no bar; the Overview card's runs bar is the one bar.
  const head = layout ? barless(pm) : pm;
  paintRunStatus(root.querySelector('.gpage-card .run-status'), head, { hold: true,   // run 3 (D10); slice 3: keep the last bar
    ...(confirm && layout ? { detailHref: featureShipHref(row.groupId) } : {}) });
  // Run 3 (D15): the facts block — Project, Runs, Total cost, Labels (the read-only union of the members' labels).
  const kv = root.querySelector('.gpage-card > .rd-kv:not(.gpage-labels)');
  const { done, total } = m.count;
  setFactText(kv, 'project', view.project || '');
  // Said once: while the group bar shows, its label carries "{done} done"; the Runs fact then gives the total alone.
  const runs = `${total} run${total === 1 ? '' : 's'}`;
  // Slice 5 (D13): in the feature layout the tiles carry the runs and the cost, so both rows are painted empty (hidden).
  setFactText(kv, 'runs', layout ? '' : groupBarShows(pm) ? runs : `${runs} · ${done} done`);
  // groupRow's costUsd is always a number: a group with no cost yet says nothing, never "$0.00".
  setFactText(kv, 'cost', !layout && row.costUsd > 0 ? fmtUsd(row.costUsd) : '');
  const labelsHost = factRow(kv, 'labels').querySelector('.rd-kv-v');
  const labels = view.labels || [];
  if (labelsHost.dataset.sig !== labels.join('\n')) {
    labelsHost.dataset.sig = labels.join('\n');
    labelsHost.replaceChildren(...labels.map((l) => (deps.labelChip ? deps.labelChip(doc, l) : el(doc, 'span', 'label-chip', l))));
  }
  syncFacts(kv);
  const all = [...(row.planning ? [{ ...row.planning, isPlanning: true }] : []), ...row.members];
  const current = all.find((mb) => mb.model === m.current) || null;
  // Stop acts on the member the status block names (the row ⋯ Stop's call); its title says which.
  const stop = root.querySelector('.gpage-stop');
  stop.title = current ? `Stop ${current.isPlanning ? 'Planning' : `Run ${current.position}`}` : 'Stop';
  // Run 4 (D2): the question is mounted first, so the bar's Answer can name the card's own primary.
  const question = root.querySelector('.gpage-question');
  // Slice 12 (D8, D10): while an open stop is listed, its line is the way in: no step card in the slot, no bar Answer.
  const stops = layout && Array.isArray(view.stops) ? view.stops : null;
  const listed = !!stops && stops.some((l) => !l.failed);
  deps.mountQuestion(question, listed ? null : current);
  // #1747: a plain run's form drawn in the slot is the page's one primary (the feature layout keeps its own rule).
  const plainForm = !layout && typeof deps.plainQuestion === 'function' && deps.plainQuestion(question) === true;
  // Small runs: an open stop's own primary is the page's one primary, as on the run page and the Chat card.
  const stopOpen = listed || ('stop' in question.dataset && !question.hidden);
  // One next step (D8): in the feature layout the bar draws no primary and no Answer, nor what the head's main does.
  const hm = headerActions(m);
  const main = layout && view.next && view.next.main ? view.next.main : null;
  const layoutSkip = ['answer', ...(main && main.go === 'act' && main.value === 'resume' ? ['resume', 'replan'] : []),
    ...(main && main.go === 'act' && main.value === 'start' ? ['start-now'] : [])];
  syncActions(root.querySelector('.gpage-actions'), hm, { own: { stop }, pool: [stop], onAction: deps.onAction,
    disable: { 'ask-changes': "Ask for changes from the run's chat" }, labels: { answer: deps.answerLabel ? deps.answerLabel() : '', resume: deps.resumeLabel ? deps.resumeLabel() : '' },
    plain: layout ? [...((hm && hm.actions) || [])] : answerFieldOpen(question) ? ['answer'] : [],
    ...(layout ? { skip: layoutSkip } : stopOpen || plainForm ? { skip: ['answer'] } : {}) });
  // Shaper slice 4 (D1, D4, D20): the feature layout's card — no head button, the label rows, "Where the work is" and
  // (slice 10) the one runs bar. Outside the layout the head is painted as before.
  const card = root.querySelector('.gpage-card');
  ensureOverviewParts(root, card, layout);
  root.__runsPart = { view, row, deps };
  if (layout) {
    clearHead(card.querySelector('.rd-head-acts'), card.querySelector('.rd-pr-slot'));
    const om = overviewCardModel(view.feature, row, { plain: view.plain === true, costUsd: view.cost ? view.cost.totalUsd : row.costUsd, lead: view.lead || null });
    paintOverviewCard(card, om);
    // Slice 6 (D9): the role filter holds for this feature and a role still listed only.
    const f = root.__roleFilter;
    if (f && (f.gid !== row.groupId || !om || !om.roles.some((r) => r.key === f.role))) delete root.__roleFilter;
    if (om) root.__roleLabels = new Map(om.roles.map((r) => [r.key, r.label]));
    paintRolePressed(card.querySelector(':scope > .gpage-labels'), root.__roleFilter ? root.__roleFilter.role : null);
  } else if (deps.paintHead) {
    paintNextMain(card.querySelector('.rd-head-acts'), null);   // a head that was in the layout drops its main
    deps.paintHead(root.querySelector('.gpage-card .rd-head-acts'), root.querySelector('.gpage-card .rd-pr-slot'),
      groupHead({ state: m.state, prs: groupPrList(row), unmarked: view.unmarked || 0, ship: view.ship || null,
        stop: row.stop || null, owned: row.groupKind === 'sequence' }));
  }
  // Small runs D3 (D7): the Requirements tab exists only while `view.requirements` (a marked feature, flag on); slice 6
  // (D2): so does the whole feature layout.
  syncFeatureLayout(root, layout);
  for (const t of root.querySelectorAll('.gpage-tabs .rd-tab')) {
    t.hidden = !offered(t.dataset.tab);
    t.setAttribute('aria-selected', String(t.dataset.tab === tab));
    t.classList.toggle('active', t.dataset.tab === tab);
  }
  for (const p of root.querySelectorAll('.gpage-panel')) p.hidden = p.dataset.tab !== tab;
  // Slice 3: a frame that changes nothing in the table keeps its nodes (a focused row, the scroll anchor).
  // s8 (D6, D14): the link marks, the kept run and a focused row survive the repaint; another feature drops the keep.
  if (!layout) delete root.__roleFilter;
  paintRunsPart(root);
  if (stops) syncStopList(root, stops, deps.stopDeps);
  if (layout) paintNextHead(root, view, head, deps);
  // D12: the rows carry no listeners, so keepUnchanged may keep or replace them (a focused run link moves to its successor).
  if (tab === 'requirements') {
    if (layout) deps.mountOverview(root.querySelector('.gpage-overview'), { shipFirst: true });   // slice 6 (D3): Ship card first
    const host = root.querySelector('.gpage-requirements');
    const node = deps.mountRequirements ? deps.mountRequirements(host, row) : null;
    if (node) keepUnchanged(host, [node]);
  }
  if (tab === 'overview') deps.mountOverview(root.querySelector('.gpage-overview'));
  if (tab === 'decisions') deps.mountDecisions(root.querySelector('.gpage-decisions'), row);
  if (layout && view.cost) keepUnchanged(root.querySelector('.gpage-panel[data-tab="cost"]'), [renderFeatureCost(doc, view.cost)]);
  if (layout && tab === 'logs' && deps.mountStepLog) deps.mountStepLog(root.querySelector('.gpage-steplog'), row);
  // Slice 5 (E3): in the layout the Log tab's Run logs fold holds these links, so the separate list stays hidden.
  if (layout) root.querySelector('ul.gpage-logs').hidden = true;
  keepUnchanged(root.querySelector('.gpage-logs'), runLogItems(row, deps.logsHref).map((it) => {
    const li = el(doc, 'li', 'gpage-log');
    const a = el(doc, 'a', 'btn btn-sm btn-quiet', 'Open logs');
    a.setAttribute('href', it.href);
    li.append(el(doc, 'span', 'gpage-log-title', it.title), a);
    return li;
  }));
}

/** Slice 5 (E3): the group's run-log links, one per member (Planning first, as its own member): its title (`Planning`,
 *  `{position} · {title}` for a numbered member, `(untitled)` without one), its logs page and whether it has a run.
 *  The page's Open logs list draws every item; the feature Log's Run logs fold only those with a run. */
export function runLogItems(row, logsHref) {
  const all = [...(row.planning ? [{ ...row.planning, isPlanning: true }] : []), ...(row.members || [])];
  const numbered = (mb) => !mb.isPlanning && !mb.adhoc && row.groupKind !== 'user';
  return all.map((mb, i) => ({ key: mb.isPlanning ? 'planning' : `member-${i}`,
    title: mb.isPlanning ? 'Planning' : `${numbered(mb) ? `${mb.position} · ` : ''}${mb.title || '(untitled)'}`,
    href: logsHref(mb), hasRun: !!mb.pipelineId }));
}

/** D15: the plan / gate receipts a run already carries client-side (its ledger rows, progressFacts.reviews and its
 *  manifest's labels). No fetch. A finished member whose raw run is only its History row has none. */
export function runReceipts(run) {
  const r = run || {};
  const nodes = (r.stepper && r.stepper.graph && r.stepper.graph.nodes) || [];
  const node = (id) => nodes.find((n) => n && n.id === id) || null;
  const out = [];
  const planned = (r.steps || []).some((s) => s && s.status === 'done' && (node(s.nodeId) || {}).key === 'planner');
  if (planned) out.push('Plan accepted');
  const reviews = (r.progressFacts && r.progressFacts.reviews) || {};
  for (const [id, f] of Object.entries(reviews)) {
    const n = node(id);
    if (!n || !f) continue;
    const b = Number(f.blocking) || 0;
    const fx = Number(f.fixed) || 0;   // blockers a refiner fixed in this pass
    out.push(`${n.label || n.key || id} · pass ${Number(f.pass) || 1} · ${b ? `${b} blocking, sent back` : 'passed'}${fx ? `, ${fx} fixed` : ''}`);
  }
  return out;
}
