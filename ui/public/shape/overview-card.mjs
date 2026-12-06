// ui/public/shape/overview-card.mjs — the feature page's Overview status card (Shaper slice 4, R-po-2), in the feature
// layout only: the label rows (Goal, Effort, Requirements), "Where the work is" (branch, Pull request, base) and the
// one runs-done bar (slice 10), the card's only bar. One pure model (every text on the card comes
// from it), one idempotent painter, and the lead read that picks the plain or the technical wording (D18).
import { renderRoute } from '../run-head.mjs';
import { setFactText, factRow, syncFacts } from '../run-page-head.mjs';
import { effortLineModel, renderEffortLine } from './effort-line.mjs';
import { ledgerEntries, markOpen } from './feature-view.mjs';
import { loadAnswerer } from '../answerer.mjs';
import { isPlainLead } from '../../../src/shared/answerer.mjs';
import { roleOfPerspective } from '../../../src/shared/shape/feature-record.mjs';
import { pickReasonShown } from '../../../src/shared/shape/stored-words.mjs';
import { noCriteriaOf, overviewRolesOf, renderOverviewRoles } from './overview-roles.mjs';
import { statTiles } from '../stat-tiles.mjs';
import { fmtUsd, fmtDur } from '../graph/run-decor.mjs';
import { groupBarShows } from '../run-status-card.mjs';
import { paintChainBar, paintBarAria } from '../run-progress-bar.mjs';
import { featureBarOf } from '../../../src/shared/shape/feature-bar.mjs';
import { criteriaOn } from './effort-word.mjs';
import { criteriaWords } from '../../../src/shared/shape/stored-words.mjs';

/** The card's label rows, a second fact block (D8). */
export const OVERVIEW_LABELS = Object.freeze([['goal', 'Goal'], ['effort', 'Effort'], ['requirements', 'Requirements']]);

const FEATURE_BRANCH = "The feature's branch";
const text = (t) => ({ kind: 'text', text: t });
const mono = (t) => ({ kind: 'mono', text: t });
const link = (pr) => ({ kind: 'link', text: `#${pr.number}`, href: pr.url });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** D15: the feature's open, non-draft PRs, one per number, ascending. */
function openPrs(feature) {
  const byNumber = new Map();
  for (const s of feature.slices || []) {
    const pr = s && s.pr;
    if (pr && pr.state === 'OPEN' && !pr.draft && Number.isInteger(pr.number) && pr.url && !byNumber.has(pr.number)) byNumber.set(pr.number, pr);
  }
  return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

/** D13 to D16: "Where the work is" as renderRoute reads it: branch, Pull request, base (left out with no base). */
export function routeRowsOf(feature, done, total, { plain = false, markCount = 0 } = {}) {
  const ov = feature.overview || {};
  const rows = [];
  // D14: the branch row.
  const named = done > 0 ? ov.branch : ov.started;
  rows.push({ kind: 'branch', state: done === 0 ? 'future' : done >= total ? 'done' : 'working',
    place: [!plain && named ? mono(named) : text(FEATURE_BRANCH)],
    second: [text(done === 0 ? 'Nothing is in it yet' : done >= total ? `All ${total} runs are in it` : `${done} of ${total} runs are in it`)] });
  // D15: the Pull request row, always drawn.
  const open = openPrs(feature);
  const shipped = !!(feature.ship && feature.ship.mode);
  let pr;
  if (open.length === 1) pr = { state: 'review', second: [link(open[0]), text(' is open')] };
  else if (open.length > 1) pr = { state: 'review', second: [link(open[0]), text(' to '), link(open.at(-1)), text(' are open')] };
  else if (markCount > 0) pr = { state: 'future', second: [text(`Opens after your ${plural(markCount, 'mark')}`)] };
  else if (!shipped) pr = { state: 'future', second: [text('Opens at Ship')] };
  else pr = { state: 'done', second: [] };
  rows.push({ kind: 'pr', state: pr.state, place: [text('Pull request')], second: pr.second });
  // D16: the base row.
  const base = feature.ship && feature.ship.smallRuns && feature.ship.smallRuns.base;
  if (base) rows.push({ kind: 'target', state: 'future', place: [plain ? text('The base branch') : mono(base)], second: [text('When the feature ships')] });
  let current = rows.findIndex((r) => r.state === 'working' || r.state === 'review');
  if (current < 0) current = rows.map((r) => r.state !== 'future').lastIndexOf(true);
  return { rows, fold: null, current: Math.max(0, current) };
}

/** Slice 5 (D7 to D11): the tiles at the foot of the card: runs done, requirements built (none without a requirement),
 *  cost (none before there is one, spelled as the Cost tab's Total), time (the feature's span; none without a start). */
function tilesOf(feature, done, total, costUsd, now, criteria = false) {
  const tiles = [{ key: 'runs', value: `${done} of ${total}`, label: 'runs done' }];
  const entries = feature.ship && feature.ship.smallRuns ? ledgerEntries(feature) : [];
  if (entries.length) {
    const built = entries.filter((x) => x.e.shown.mark === 'check').length;
    tiles.push({ key: 'requirements', value: `${built} of ${entries.length}`, label: `${criteriaWords(criteria).lower} built` });
  }
  if (costUsd > 0) tiles.push({ key: 'cost', value: fmtUsd(costUsd), label: 'cost' });
  const ov = feature.overview || {};
  const since = Date.parse(ov.since);
  if (Number.isFinite(since)) {
    const until = Date.parse(ov.until);
    tiles.push({ key: 'time', value: fmtDur(Math.max(0, (Number.isFinite(until) ? until : now) - since)), label: 'time' });
  }
  return tiles;
}

/** The card's model (pure; null without a feature or a row). `row` is the page's groupRow output; `costUsd` is the
 *  feature's cost (the Cost tab's Total), `now` the clock for a feature not shipped yet. */
export function overviewCardModel(feature, row, { plain = false, costUsd, now = Date.now(), lead = null,
  criteria = criteriaOn(undefined, !!(feature && feature.ship && feature.ship.smallRuns)) } = {}) {
  if (!feature || !row || !row.model) return null;
  const m = row.model;
  const ov = feature.overview || {};
  const care = feature.care || {};
  const total = (m.count && m.count.total) || 0;
  const done = (m.count && m.count.done) || 0;
  // Small runs slice 9 (D7): the one fill of the feature's bars; a flag-started row counts the Verifier's check too.
  const bar = featureBarOf(row);
  const marks = markOpen(feature) ? (feature.ship.smallRuns.confirmed || []).filter((e) => e && (e.state === 'waiting' || e.state === 'needs-reason')).length : 0;
  return {
    goal: typeof ov.goal === 'string' ? ov.goal : '',
    effort: { chosen: care.position || null, pick: care.worcaPick || null, reason: typeof ov.reason !== 'string' ? '' : criteria ? pickReasonShown(ov.reason) : ov.reason,   // slice 12: no count, as the Start card
      runs: Array.isArray(feature.slices) && feature.slices.length ? feature.slices.length : null },
    roles: overviewRolesOf(feature, { asking: roleOfPerspective(lead), criteria }),   // slice 6 (R-ux-2): the lead's role asks
    route: routeRowsOf(feature, done, total, { plain, markCount: marks }),
    // Slice 10 (D8): the one bar, dev's chain-bar rule, labelled with the runs done of the runs. Slice 9 of the small runs
    // (D7, D11): its fill, values and words are featureBar's; `done` and `total` are the progressbar's value and max.
    runsBar: { show: groupBarShows(m), done: bar.valueNow, total: bar.valueMax, fraction: bar.fill, text: bar.label },
    tiles: tilesOf(feature, done, total, costUsd, now, criteria),
    criteria,
    noCriteria: noCriteriaOf(feature),
  };
}

/** Slice 6 (D12): the role buttons are rebuilt only when a role's key, badge, dot or count changes; a rebuild gives the
 *  focus back to the button of the same role. No role paints the row empty, so syncFacts hides it. */
function paintRoles(host, roles, { noCriteria = false, criteria = false } = {}) {
  const sig = JSON.stringify([noCriteria, criteria, roles.map((r) => [r.key, r.badge, r.dot, r.built, r.total])]);
  if (host.dataset.sig === sig) return;
  host.dataset.sig = sig;
  const a = host.ownerDocument.activeElement;
  const had = a && host.contains(a) && a.matches('button.ov-role') ? a.dataset.role : null;
  if (noCriteria) { host.replaceChildren(host.ownerDocument.createTextNode(`No ${criteriaWords(criteria).many} to verify`)); return; }
  host.replaceChildren(...(roles.length ? [renderOverviewRoles(host.ownerDocument, roles)] : []));
  if (had) [...host.querySelectorAll('button.ov-role')].find((b) => b.dataset.role === had)?.focus({ preventScroll: true });
}

const setAttr = (node, name, value) => { if (node.getAttribute(name) !== value) node.setAttribute(name, value); };

/** Slice 12 (H2, H6): the Requirements label names the story criteria, with the tip as title and description (no tab stop). */
function paintCriteriaLabel(dt, criteria) {
  if (!dt) return;
  const w = criteriaWords(criteria);
  if (dt.textContent !== w.name) dt.textContent = w.name;
  for (const a of ['title', 'aria-description']) {
    if (w.tip) setAttr(dt, a, w.tip);
    else if (dt.hasAttribute(a)) dt.removeAttribute(a);
  }
}

/** Paint the model into the card (idempotent: an equal model changes no node). */
export function paintOverviewCard(card, model) {
  if (!card || !model) return;
  const doc = card.ownerDocument;
  const labels = card.querySelector(':scope > .gpage-labels');
  if (labels) {
    setFactText(labels, 'goal', model.goal);
    const host = factRow(labels, 'effort').querySelector('.rd-kv-v');
    const e = model.effort;
    const sig = JSON.stringify(e);
    if (host.dataset.sig !== sig) {
      host.dataset.sig = sig;
      host.replaceChildren(...(e.chosen || e.pick ? [renderEffortLine(doc, effortLineModel(e))] : []));
    }
    paintCriteriaLabel(factRow(labels, 'requirements').querySelector('.rd-kv-k'), model.criteria === true);
    paintRoles(factRow(labels, 'requirements').querySelector('.rd-kv-v'), model.roles, { noCriteria: model.noCriteria === true, criteria: model.criteria === true });
    syncFacts(labels);
  }
  renderRoute(card.querySelector(':scope > .gpage-route'), model.route, {});
  // D15: the tile row is replaced only when its text changes, so a frame that changes nothing records no mutation.
  const tiles = card.querySelector(':scope > .gpage-tiles');
  const tileSig = (model.tiles || []).map((t) => `${t.value} ${t.label}`).join('|');
  if (tiles && tiles.dataset.sig !== tileSig) {
    tiles.dataset.sig = tileSig;
    tiles.replaceChildren(...[statTiles(doc, model.tiles.map(({ value, label }) => ({ value, label })))].filter(Boolean));
  }
  // Slice 10 (D11): no stage bar on the card, also when the status block's hold kept one from outside the layout.
  const stageBar = card.querySelector('.run-status-bar');
  if (stageBar && !stageBar.hidden) stageBar.hidden = true;
  paintRunsBar(card.querySelector('.gpage-runs-bar'), model.runsBar);
}

/** Slice 10 (D7 to D9): the one bar, a progressbar over the runs done; repainted only when its numbers change, or when it
 *  shows again after it was hidden. */
function paintRunsBar(host, b) {
  if (!host) return;
  if (!b.show) {
    if (!host.hidden) host.hidden = true;
    return;
  }
  const sig = JSON.stringify([b.total, b.fraction, b.text]);
  if (host.dataset.sig !== sig || host.hidden) {
    host.dataset.sig = sig;
    paintChainBar(host, { total: b.total, fraction: b.fraction, text: b.text });
  }
  paintBarAria(host, { valueNow: b.done, valueMax: b.total, valueText: b.text });
}

/** D18, slice 6 (D3): the person's lead and whether the card reads plain (only for a plain lead). A failed read is
 *  technical with no lead. */
export function overviewLeadOf(fetchFn) {
  return Promise.resolve().then(() => loadAnswerer(fetchFn)).then((p) => {
    const lead = p && typeof p.lead === 'string' ? p.lead : null;
    return { plain: isPlainLead(lead), lead };
  }).catch(() => ({ plain: false, lead: null }));
}

/** D18: whether the card reads plain: only for a plain lead; no lead, another lead or a failed read is technical. */
export function overviewPlainOf(fetchFn) {
  return overviewLeadOf(fetchFn).then((r) => r.plain);
}
