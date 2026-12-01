// ui/public/shape/feature-view.mjs — Shaper s3: the feature's head-less view for the Plans tab and the group page's
// Overview tab. The run model (run-status-card.mjs) owns the head, status line, bars and members on the group page;
// this view adds the re-planned note, the open step (deps.mountAsk), the step log, the Ship card (s4) and the controls
// (feature-actions.mjs). featureHeadline stays for the Plans row's summary line.
import { featureCardModel, paintFeatureLog } from './feature-card.mjs';
import { paintFeatureActions } from './feature-actions.mjs';
import { renderShipCard, saveAcceptance, confirmRequirement, acknowledgeNote, answerNote, addFixRunsOf } from './ship-card.mjs';
import { buildRequirementRoleFolds } from './role-rows.mjs';
import { reasonLine } from '../../../src/shared/shape/ship-ledger.mjs';
import { CONFIRM_ROLES, roleOfPerspective, perspectiveOfRole } from '../../../src/shared/shape/feature-record.mjs';
import { criterionPerspective } from '../../../src/shared/shape/requirements.mjs';
import { flagOn } from '../flags.mjs';
import { buildCheckFold, buildCheckRows } from './check-row.mjs';
import { featureShipHref } from '../run-page-head.mjs';
import { decisionTabModel } from '../../../src/shared/shape/decision-rows.mjs';
import { logTabModel, LOG_CAP } from '../../../src/shared/shape/log-rows.mjs';
import { criteriaCount, criteriaWords } from '../../../src/shared/shape/stored-words.mjs';
import { criteriaOn } from './effort-word.mjs';

const range = (xs) => (xs.length === 1 ? `slice ${xs[0]}` : `slices ${xs[0]}–${xs[xs.length - 1]}`);

export function featureHeadline(f) {
  if (f.status === 'canceled') return `Canceled · ${f.done} of ${f.total} slices done`;
  if (f.status === 'replanned' || f.status === 'replanning') return 'Re-planned';
  if (f.status === 'done') return `All ${f.total} slices done`;
  if (f.halted) {
    const word = f.halted.state === 'paused' ? 'paused' : f.halted.state === 'failed' ? 'could not start'
      : f.halted.state === 'missed' || f.halted.state === 'canceled' ? 'did not start' : 'stopped';
    return `Slice ${f.halted.index} ${word}${f.halted.waiting.length ? ` · ${range(f.halted.waiting)} waiting` : ''}`;
  }
  return `${f.done} of ${f.total} slices done`;
}

/** Run 4 (D18): the feature's card model, also for the group page's header ⋯. */
export const featureModelOf = (f, snapOf) => featureCardModel({ card: { pipelineId: f.originPipelineId || null, feature: f, log: f.log || [] }, snapOf: snapOf || (() => null) });

/** s4: the Ship card (ship-card.mjs) in place of the old Ship as block: the waiting line while runs go on, the ready
 *  card without Not now, the applied card once shipped; nothing for a canceled or re-planned feature. */
function shipBlock(doc, f, deps = {}) {
  const s = f.ship || {};
  const phase = s.mode ? 'applied' : s.ready ? 'ready' : f.status === 'active' ? 'waiting' : null;
  if (!phase) return doc.createDocumentFragment();
  // One ship flow: the ready card's Create PR opens the shared dialog (setShipDialogOpener); nothing is posted here.
  // Shaper requirements s3: the ledger's marks save through the one helper the chat card uses (R-arch-7).
  // Feature D1 (D14): a marked feature's Ship is the small-runs card, the one card's ship step's; Mark confirmed posts
  // through the one helper both use.
  const sr = s.smallRuns && phase !== 'waiting' ? s.smallRuns : null;
  const card = renderShipCard(doc, { phase, featureId: f.id, title: f.title, runs: f.total, ...(typeof f.hasChat === 'boolean' ? { hasChat: f.hasChat } : {}), files: s.files, added: s.linesAdded,
    deleted: s.linesRemoved, suggested: s.suggested, result: s.result || null, ...(s.acceptance ? { acceptance: s.acceptance } : {}),
    ...(sr ? { smallRuns: sr, shipMode: s.mode || null, plain: !!deps.plain, prUnknown: !!deps.prUnknown } : {}) },
  sr ? { onConfirm: (id, mark, reason) => confirmRequirement(f.id, id, mark, reason),
    onAcknowledge: (note) => acknowledgeNote(f.id, sr.findings?.checkAt, note),
    onAnswer: (note, answer, opts) => answerNote(f.id, sr.findings?.checkAt, note, answer, opts),
    onAddFixRuns: () => addFixRunsOf(f) } : s.acceptance ? { onMark: (entries) => saveAcceptance(f.id, entries) } : {});
  card.dataset.needsGit = '';   // shipping opens pull requests: hidden while git is missing (git-gate.mjs)
  return card;
}

/** Feature page slice 6 (D13): a mark is open while the feature is ready to ship, not shipped, and a confirmed
 *  requirement still waits for its mark or for a reason. The page bar then offers Mark and ship. */
export function markOpen(f) {
  const s = f && f.ship;
  if (!s || !s.smallRuns || !s.ready || s.mode) return false;
  return (s.smallRuns.confirmed || []).some((e) => e && (e.state === 'waiting' || e.state === 'needs-reason'));
}

/**
 * deps: { act(action, body, {focus}) → Promise<{ok, error?}>, confirm, openRun(ref), openPlan(controls), snapOf?(pid),
 *         pause?(target, btn), stop?(target), mountAsk?(slot, step), runsOpen?: boolean, error?: string,
 *         omit?: string[] (feature-actions keys the host's model footer already shows), inGroup?: boolean (the group page:
 *         no merge-order line and no ⋯, the page header owns both), shipFirst?: boolean (slice 6: the Ship card first, no
 *         step log or merge-order line: the feature page's Requirements tab) }
 */
export function renderFeature(doc, f, deps) {
  const h = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const m = featureModelOf(f, deps.snapOf);
  const el = h('section', `shape-feature${m.controls && m.controls.halted ? ' is-halted' : ''}`);
  el.dataset.feature = f.id;
  // F47: the host asked for an earlier feature; this is the one its Re-plan the rest started.
  if (f.replanOf) el.appendChild(h('div', 'shape-feature-replanned', 'Re-planned: the runs below replace the earlier outline'));
  // A slot only: the host swaps in its persistent ask element (P12), so a repaint never wipes a typed answer.
  if (m.step && deps.mountAsk) { const slot = h('div', 'shape-feature-ask'); el.appendChild(slot); deps.mountAsk(slot, m.step); }
  // Feature page slice 6 (D4): the Requirements tab shows the Ship card first; the step log lives on the Log tab, and
  // the Runs tab states the merge order.
  if (deps.shipFirst) el.prepend(shipBlock(doc, f, deps));
  else {
    const log = h('ol', 'chat-rc-log shape-feature-log'); log.setAttribute('aria-label', 'Steps');
    el.appendChild(log);
    paintFeatureLog(doc, log, m.log);
    // Run 4 (D17): the group page states the merge order on its Runs tab and owns the ⋯ in its header.
    if (f.slices.length > 1 && !deps.inGroup) {
      const order = h('div', 'shape-feature-order', 'Merge in order: each run\'s branch starts from the one before.');
      order.dataset.needsGit = '';
      el.appendChild(order);
    }
    el.appendChild(shipBlock(doc, f, deps));
  }
  const foot = h('div', 'shape-feature-actions');
  el.appendChild(foot);
  paintFeatureActions(doc, foot, m.controls, deps, { omit: deps.omit || [], menu: !deps.inGroup });
  return el;
}

// ---- Shaper small runs D3: the feature page's Requirements and Decisions (ui/public/group-page.mjs tabs) ----

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const pad2 = (n) => String(n).padStart(2, '0');
const clockOf = (at) => { const d = at ? new Date(at) : null; return d && !Number.isNaN(d.getTime()) ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}` : ''; };
/** A row's mark name for screen readers: the state alone, since the note already says the word. */
const MARK_NAMES = Object.freeze({ check: 'met', live: 'in progress', wait: 'waiting', '?': 'needs you', paused: 'paused', x: 'not met', none: 'dropped' });
const RELEASE = Object.freeze({ key: 'release', label: 'Release' });

/** The role key of an owned requirement id, by its id prefix (a CONFIRM_ROLES key; none is Release). */
export function requirementRoleOf(id) {
  return roleOfPerspective(criterionPerspective(id, { smallRuns: true })) || RELEASE.key;
}

/** The ship ledger's entries in agreed order (`f.requirementKinds`), each with its role key (a confirmed one's own role,
 *  an owned one's by its id prefix; none is Release). Only entries the server gave a status (`shown`). */
export function ledgerEntries(f) {
  const sr = f.ship.smallRuns;
  const byId = new Map([...(sr.owned || []).map((e) => [e.id, { e, owned: true }]), ...(sr.confirmed || []).map((e) => [e.id, { e, owned: false }])]);
  const order = Array.isArray(f.requirementKinds) && f.requirementKinds.length ? f.requirementKinds.map((k) => k.id) : [...byId.keys()];
  return order.map((id) => byId.get(id)).filter((x) => x && x.e.shown).map(({ e, owned }) => ({ e, owned,
    role: owned ? requirementRoleOf(e.id) : e.role }));
}

const ariaOf = (e) => (e.shown.word === 'gap accepted' ? 'gap accepted' : MARK_NAMES[e.shown.mark] || 'waiting');

/** Run 13: a Requirements-tab row on the Ship grid (flag on). The note is its own cell at the row's end: an owned row's
 *  run ("run 4", a link when it has a page) then its word with no dot; a waiting row's word alone (the fold names the
 *  role); any other row the server's text. Plain: no id column, the tooltip "{text} · {state}[ · HH:MM]" only. */
function gridRow(e, owned, label, at, href, plain) {
  const ran = owned && Number.isInteger(e.run);
  const note = ran ? (href ? e.shown.word : `${e.shown.owner} ${e.shown.word}`) : e.state === 'waiting' ? e.shown.word : e.shown.text;
  const tail = `${e.shown.text}${at ? ` · ${at}` : ''}`;
  return { label, pass: e.shown.mark === 'check', mark: e.shown.mark, ariaLabel: ariaOf(e), icon: '', noteEnd: true,
    ...(plain ? { textWrap: true, tip: `${label} · ${tail}`, quietTip: true } : { id: e.id, idCol: true, tip: `${e.id} · ${label} · ${tail}` }),
    data: { key: e.id, owner: e.shown.owner, role: e.shown.role || null },
    note, ...(href ? { noteLead: { text: e.shown.owner, href }, noteSep: ' ' } : {}) };
}

/**
 * The Requirements tab (owner direction db793abc0): the caption, then one role fold per role (role-rows.mjs
 * buildRequirementRoleFolds, the Requirements step's) in CONFIRM_ROLES order, each with its count and how many are met,
 * not met, dropped or open. A role whose requirements are all met starts closed, any other open. Each row: the state mark, the id, the
 * text on one line, the server's status `shown.text` (`run N` a link to that run's page when `runHref(N)` names one).
 * Null without a small-runs ledger. No listeners on the rows: a repaint (group-page.mjs keepUnchanged) may replace them.
 * Run 13 (flag shaperSmallRuns on, brief F5 and F6): the rows sit on the Ship card's grid (`is-grid`): mark, an empty
 * icon column, id, the text, the note at the row's end ("run 4" then its word, no dot; a waiting row names no role, the
 * fold's icon does). Each head shows the role's icon and always counts the open ones ("· 0 open"). `plain` (the lead's
 * plain wording) drops the id column and the id in the tooltip. Flag off, `plain` is ignored.
 */
export function renderFeatureRequirements(doc, f, { runHref = () => null, plain = false } = {}) {
  if (!f || !f.ship || !f.ship.smallRuns) return null;
  const h = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const all = ledgerEntries(f);
  const grid = flagOn('shaperSmallRuns', doc);
  const box = h('div', `plan-body srows shape-feature-reqs${grid ? ` is-grid${plain ? ' is-plain' : ''}` : ''}`);
  const byPerson = all.filter((x) => !x.owned).length;
  const byNone = all.filter((x) => x.owned && x.e.status === 'unowned').length;
  box.appendChild(h('p', 'cap shape-feature-reqs-cap', all.length
    ? `${criteriaCount(all.length, grid)} · ${all.length - byPerson - byNone} owned by a run · ${byPerson} you confirm${byNone ? ` · ${byNone} owned by no run` : ''}` : criteriaCount(0, grid)));
  if (!all.length) return box;
  const roles = [...CONFIRM_ROLES, RELEASE];
  const groups = roles.map((role) => ({ role, rows: all.filter((x) => x.role === role.key) })).filter((g) => g.rows.length).map(({ role, rows }) => {
    const met = rows.filter((x) => x.e.shown.mark === 'check').length;
    // Decided, not open: read from the ledger entry (`shown.mark` x also marks a missing reason and an accepted gap).
    const decided = (mark) => rows.filter((x) => x.e.state === 'confirmed' && x.e.mark === mark).length;
    const notMet = decided('not-met');
    const dropped = decided('dropped');
    const open = rows.length - met - notMet - dropped;
    const part = (n, word) => (n ? ` · ${n} ${word}` : '');
    return { key: role.key, perspective: role.key === RELEASE.key ? null : perspectiveOfRole(role.key), label: role.label, lead: false,
      summary: `${rows.length} · ${met} met${part(notMet, 'not met')}${part(dropped, 'dropped')}${grid ? ` · ${open} open` : part(open, 'open')}`,
      state: met === rows.length ? 'clean' : 'open', mark: 'wait', markWord: 'not all met', findings: [],
      rows: rows.map(({ e, owned }) => {
        const label = reasonLine(e.text);
        const at = clockOf(e.at);
        const href = owned && Number.isInteger(e.run) ? runHref(e.run) : null;
        if (grid) return gridRow(e, owned, label, at, href, plain);
        return { id: e.id, idCol: true, label, pass: e.shown.mark === 'check', mark: e.shown.mark, ariaLabel: ariaOf(e),
          tip: `${e.id} · ${label} · ${e.shown.text}${at ? ` · ${at}` : ''}`, data: { key: e.id, owner: e.shown.owner, role: e.shown.role || null },
          ...(href ? { note: e.shown.word, noteLead: { text: e.shown.owner, href } } : { note: e.shown.text }) };
      }) };
  });
  const { el } = buildRequirementRoleFolds(doc, groups, { roleIcons: grid, sectionFallback: criteriaWords(grid).name });
  box.appendChild(el);
  return box;
}

/** Slice 4: the Decisions row as paintFeatureLog's `runNote` line. */
const logLine = (l) => ({ key: l.key, run: l.run, text: l.text, detail: l.detail, runLabel: l.runLabel, href: l.href, tip: l.tip, srText: l.srText });
/** A fold line as a buildCheckRows item: the same sentence, run and title as a row. */
const foldItem = (l) => ({ label: l.text, pass: true, noMark: true, textWrap: true, noteEnd: true, data: { key: l.key },
  note: l.href ? '' : l.runLabel, ...(l.href ? { noteLead: { text: l.runLabel, href: l.href }, noteSep: '' } : {}),
  tip: l.tip, quietTip: true, ...(l.srText ? { srText: l.srText } : {}) });

/** The tab's top sentence in `lead` (both tabs: Decisions and Log); while decisions wait, the waiting link takes the
 *  place of its "Nothing here needs you." (D1, E1). The
 *  link is kept while its words and target hold, so a repaint never takes the focus from it. `optsOf()` gives the host's
 *  latest opts, read on a click. */
function paintWaitingLead(doc, lead, model, f, optsOf) {
  const old = lead.querySelector(':scope > a.rd-fact-link');
  if (!model.waiting) { lead.replaceChildren(model.lead); return; }
  const { target } = model.waiting;
  const href = target.kind === 'ship' ? featureShipHref(f.id) : `#feature/${f.id}`;
  let a = old;
  if (!a) {
    a = doc.createElement('a');
    a.className = 'rd-fact-link';
    a.addEventListener('click', (e) => {
      e.preventDefault();
      const o = optsOf() || {};
      const t = a.__target || {};
      if (t.kind === 'ship') o.openShip?.();
      else o.openStop?.(t.key);
    });
  }
  const head = model.lead.replace(/ Nothing here needs you\.$/, '');
  a.__target = target;
  if (a.textContent !== model.waiting.text) a.textContent = model.waiting.text;
  if (a.getAttribute('href') !== href) a.setAttribute('href', href);
  if (lead.firstChild?.nodeValue !== head || lead.childNodes.length !== 3 || lead.childNodes[2] !== a) lead.replaceChildren(head, ' ', a);
}

/** Put `nodes` as `host`'s children in this order, moving only what is out of place (a moved node loses the focus). */
function placeChildren(host, nodes) {
  nodes.forEach((n, i) => { if (host.childNodes[i] !== n) host.insertBefore(n, host.childNodes[i] || null); });
  while (host.childNodes.length > nodes.length) host.lastChild.remove();
}

/**
 * Slice 4 (D1-D6, D8): the Decisions tab of a small-runs feature, drawn from decisionTabModel (decision-rows.mjs): the
 * lead sentence and, while decisions wait, the waiting link; "Decided for you by Worca", then "Decided by you", each a
 * meta-label head over a .srows list of sentence, run and Show (paintFeatureLog `runNote`); then the closed fold of
 * plans approved without changes. Paints nothing without a small-runs ledger. A repaint of the same model changes no
 * node; a changed one keeps each group's section and list, so open Shows and the focus survive.
 * opts: { plain, runTitleOf(n), runHref(n), timeOf(at), stops: stopLinesOf lines, openStop(key), openShip() }
 */
export function paintFeatureDecisions(doc, host, f, opts = {}) {
  const sr = f && f.ship && f.ship.smallRuns;
  if (!sr) return;
  const h = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const titleOf = (n) => (Array.isArray(f.slices) ? f.slices.find((x) => x.index === n)?.title : '') || '';
  const next = f.next && f.next.kind === 'stop' && (f.next.key === 'verifier' || f.next.key === 'replan') ? f.next.key : null;
  const model = decisionTabModel(f, { plain: !!opts.plain, criteria: criteriaOn(doc, true), runTitleOf: opts.runTitleOf || titleOf, runHref: opts.runHref || (() => null),
    timeOf: opts.timeOf || clockOf, waiting: { stops: Array.isArray(opts.stops) ? opts.stops : [], question: next, ship: markOpen(f) } });
  if (!model) return;
  host.__decisionOpts = opts;
  const sig = JSON.stringify([f.id, model]);
  if (host.dataset.sig === sig) return;
  host.dataset.sig = sig;
  host.classList.add('plan-body', 'srows', 'shape-feature-decisions');

  const lead = host.querySelector(':scope > p.shape-decisions-lead') || h('p', 'shape-decisions-lead');
  paintWaitingLead(doc, lead, model, f, () => host.__decisionOpts);

  const sections = model.groups.map((g) => {
    let section = host.querySelector(`:scope > section.shape-decisions-group[data-by="${g.by}"]`);
    if (!section) {
      section = h('section', 'shape-decisions-group');
      section.dataset.by = g.by;
      const list = h('ul', 'plan-checks');
      list.setAttribute('aria-label', g.head);
      section.append(h('h3', 'shape-decisions-head'), list);
    }
    const head = section.querySelector(':scope > h3.shape-decisions-head');
    head.replaceChildren(`${g.head} · ${g.count}`);
    if (g.tip) { head.title = g.tip; head.append(h('span', 'sr-only', ` · ${g.tip}`)); } else head.removeAttribute('title');
    return { g, section };
  });

  let fold = host.__decisionFold || null;
  if (model.fold) {
    if (!fold) {
      fold = buildCheckFold(doc, model.fold, 'Plans', { text: (c) => c.text, rows: (d, c) => buildCheckRows(d, { items: c.lines.map(foldItem) }) });
      host.__decisionFold = fold;
    } else fold.update(model.fold);
  } else { fold = null; host.__decisionFold = null; }

  placeChildren(host, [lead, ...sections.map((x) => x.section), ...(fold ? [fold.line, fold.rows] : [])]);
  for (const { g, section } of sections) {
    const list = section.querySelector(':scope > ul.plan-checks');
    paintFeatureLog(doc, list, g.lines.map(logLine), { srows: true, runNote: true });
    for (const l of g.lines) {
      if (!l.fact) continue;
      const li = list.querySelector(`:scope > li[data-key="${l.key}"]`);
      if (li) li.dataset.fact = l.fact;
    }
  }
}

/** A Log row's time cell title: the full local date and time of a stored time. */
const fullTimeOf = (at) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(); };
/** A Log row as a buildCheckRows item: the time in the id column (empty when none is stored), then the sentence. */
const logItem = (r) => ({ label: r.text, pass: true, noMark: true, textWrap: true, id: r.time, idCol: true, data: { key: r.key } });
/** A Run logs fold row: the member's title, then its "Open logs" link. */
const runLogItem = (i) => ({ label: i.title, pass: true, noMark: true, textWrap: true, noteEnd: true, data: { key: i.key },
  note: '', noteLead: { text: 'Open logs', href: String(i.href || '').startsWith('#') ? i.href : '#runs' }, noteSep: '' });

/**
 * Slice 5 (E1-E5): the Log tab of a small-runs feature, drawn from logTabModel (log-rows.mjs): the top sentence and,
 * while decisions wait, the waiting link (paintWaitingLead, as the Decisions tab); one newest-first `.srows` row per event,
 * run, round and Verifier check (the stored time, then the sentence), the newest LOG_CAP until "Show all {n}" is pressed;
 * at Expert with technical wording, the closed "Run logs" fold of the members that have a run. A repaint of the same
 * model changes no node; a changed one keeps each row whose words hold, the lead link and the fold with its open state.
 * opts: { plain, expert, runTitleOf(n), timeOf(at), stops, openStop(key), openShip(), runLogs: runLogItems(...) }
 */
export function paintFeatureLogTab(doc, host, f, opts = {}) {
  if (!f || typeof f !== 'object') return;
  const h = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const titleOf = (n) => (Array.isArray(f.slices) ? f.slices.find((x) => x.index === n)?.title : '') || '';
  const next = f.next && f.next.kind === 'stop' && (f.next.key === 'verifier' || f.next.key === 'replan') ? f.next.key : null;
  const model = logTabModel(f, { plain: !!opts.plain, criteria: criteriaOn(doc, !!(f.ship && f.ship.smallRuns)), runTitleOf: opts.runTitleOf || titleOf, timeOf: opts.timeOf || clockOf,
    waiting: { stops: Array.isArray(opts.stops) ? opts.stops : [], question: next, ship: markOpen(f) } });
  if (!model) return;
  host.__logOpts = opts;
  host.__logFeature = f;
  if (host.__logAll !== f.id) host.__logAll = null;
  const expanded = host.__logAll === f.id;
  const withRun = opts.expert && !opts.plain ? (Array.isArray(opts.runLogs) ? opts.runLogs : []).filter((i) => i && i.hasRun) : [];
  const sig = JSON.stringify([f.id, model, expanded, withRun]);
  if (host.dataset.sig === sig) return;
  host.dataset.sig = sig;
  host.classList.add('plan-body', 'srows', 'shape-feature-logtab');

  const lead = host.querySelector(':scope > p.shape-log-lead') || h('p', 'shape-log-lead');
  paintWaitingLead(doc, lead, model, f, () => host.__logOpts);

  const nodes = [lead];
  if (model.total) {
    const list = host.querySelector(':scope > ol.shape-log-list') || h('ol', 'plan-checks shape-log-list');
    list.setAttribute('aria-label', 'Log');
    const kept = new Map([...list.children].map((li) => [li.dataset.key, li]));
    const shown = expanded ? model.rows : model.rows.slice(0, model.cap);
    placeChildren(list, shown.map((r) => {
      const rowSig = JSON.stringify([r.text, r.time, r.at]);
      let li = kept.get(r.key);
      if (li && li.__sig === rowSig) return li;
      if (!li) { li = h('li'); li.dataset.key = r.key; }
      li.__sig = rowSig;
      const [row] = buildCheckRows(doc, { items: [logItem(r)] });
      const time = row.querySelector('.plan-check-id');
      if (r.time && time) time.title = fullTimeOf(r.at);
      li.replaceChildren(row);
      return li;
    }));
    nodes.push(list);
    if (model.total > model.cap && !expanded) {
      const all = host.querySelector(':scope > button.shape-log-all') || h('button', 'btn btn-sm btn-quiet shape-log-all');
      if (!all.__wired) {
        all.__wired = true;
        all.type = 'button';
        all.addEventListener('click', () => {
          const shownF = host.__logFeature;
          host.__logAll = shownF.id;
          paintFeatureLogTab(doc, host, shownF, host.__logOpts);
          const li = host.querySelectorAll(':scope > ol.shape-log-list > li')[LOG_CAP];
          if (li) { li.setAttribute('tabindex', '-1'); li.focus(); }
        });
      }
      all.textContent = `Show all ${model.total}`;
      nodes.push(all);
    }
  } else nodes.push(host.querySelector(':scope > p.empty-line') || h('p', 'empty-line muted', 'Nothing yet.'));

  let fold = host.__logFold || null;
  if (withRun.length) {
    const c = { items: withRun };
    if (!fold) {
      fold = buildCheckFold(doc, c, 'Run logs', { text: (x) => `Run logs · ${plural(x.items.length, 'run')}`,
        rows: (d, x) => buildCheckRows(d, { items: x.items.map(runLogItem) }) });
      host.__logFold = fold;
    } else fold.update(c);
    nodes.push(fold.line, fold.rows);
  } else host.__logFold = null;

  placeChildren(host, nodes);
}
