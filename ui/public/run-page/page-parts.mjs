// ui/public/run-page/page-parts.mjs — small painters both run pages use: the group line, the place, the rows of the sheet, the page title
// and the result card.
import { icon } from '../icons.mjs';
import { levelAtLeast } from '../ui-level.mjs';
import { runCrumbs, paintCrumbs, syncFacts } from '../run-page-head.mjs';
import { checkoutRowValue, memberLabel } from '../worktree-notice.mjs';
import { whenLabel } from '../runs-list.mjs';
import { stateLineParts } from '../run-status-card.mjs';
import { kindChip, RUN_KIND_CHIP } from '../run-kind.mjs';
import { resultModel, paintRovResult } from '../run-overview.mjs';
import { gitOnlyResults } from '../history/diff-tab.mjs';

const fullStamp = (ms) => new Date(ms).toLocaleString([], { dateStyle: 'full', timeStyle: 'long' });

export function timeEl(ms, words) {
  const t = document.createElement('time');
  t.dateTime = new Date(ms).toISOString();
  t.title = fullStamp(ms);
  t.textContent = words(ms);
  return t;
}

/** Run 3 (D6): the breadcrumb, from the run's group, and the facts rows' hidden state. The run head has no kind chip. */
export function paintRunPlace(screen, home) {
  paintCrumbs(screen.querySelector(':is(.rd-bar,.hd-bar) .rd-crumbs'), runCrumbs(home));
  syncFacts(screen.querySelector('.rd-glance .rd-kv'));
}

function rdSheetRow({ label, detail = '', value = '', tab = '', state = '', icon = null }) {
  const b = document.createElement(tab ? 'button' : 'div');
  if (tab) { b.type = 'button'; b.dataset.rdTab = tab; }
  b.className = 'rd-srow' + (tab ? ' chv' : '');
  if (state) {
    const d = document.createElement('span');
    d.className = `rg-td rg-td-${state}`;
    b.appendChild(d);
  }
  if (icon) {
    icon.classList.add('rd-srow-ico');
    icon.setAttribute('aria-hidden', 'true');
    b.appendChild(icon);
  }
  const tx = document.createElement('span');
  tx.className = 'rd-srow-tx';
  tx.textContent = label;
  if (detail) {
    const sm = document.createElement('small');
    sm.textContent = detail;
    tx.appendChild(sm);
  }
  b.appendChild(tx);
  if (value) b.appendChild(rdSrowValue(value));
  return b;
}

function rdSrowValue(text) {
  const v = document.createElement('span');
  v.className = 'rd-srow-v';
  v.textContent = text;
  return v;
}

// The run's tabs are the tab bar's: the card lists only the local copy's way out (Discard / Unlink), which
// paintActionsRowValue fills while a checkout exists. Archive is blocked until it goes, so it is never hidden.
export function rdCheckoutGroup() { return rdSheetGroup('Local copy', []); }

// The run's name as the glance's page title. Run page restyle 09 (C4): the project and the start time are the header
// state line's facts (headFactsOf's lineFacts), so the glance has no meta line.
export function paintPageHead(glance, title) {
  if (!glance) return;
  const h = glance.querySelector('.rd-page-title');
  if (h && h.textContent !== title) h.textContent = title;
  if (h && h.title !== title) h.title = title;   // D13: the heading is one line cut with "…"; the full title is the tooltip
}

/** Run page restyle 09 (C4): the chips host of the run screen's header state line (the person, then the run's kind), or
 *  null. stateLineParts builds the line once, whichever painter reaches it first, so a chip put in before the line's first
 *  paint stays. */
export function stateLineChips(screen) {
  const line = screen && screen.querySelector(':is(.rd-header,.hd-header) > .run-state-line');
  return line ? stateLineParts(line).chips : null;
}

// Projects, any way: the run's kind chip in the run page's state line (RUN_KIND_CHIP), after the person chip. A span
// with no handler, so it is safe to rebuild every paint.
export function paintRunKindChip(meta, mode) {
  if (!meta) return;
  for (const c of [...meta.children]) if (c.classList.contains('kind-chip')) c.remove();
  const chip = kindChip(document, RUN_KIND_CHIP[mode]);
  if (chip) meta.appendChild(chip);
}

// The full page puts no controls above the run's title: the bar's controls (Run after, Pause/Resume, Stop, ⋯) end the
// header's title row. The bar keeps Back (slide layout) and the breadcrumb.
export function barIntoHeader(screen) {
  const end = screen.querySelector(':scope > :is(.rd-bar,.hd-bar) > .rd-bar-end');
  const row = screen.querySelector('.rd-row1, .hd-row1');
  if (end && row) row.appendChild(end);
}

/** Run page restyle (C7): the Result card from resultModel's input; hidden too while it has no row to list (results not
 *  loaded yet, a finished run with nothing to list). */
export function paintResultCard(card, o) {
  const model = resultModel(o);
  paintRovResult(card, { ...model, hidden: model.hidden || !model.rows.length });
}

/** C7: the tasks a run finished: the distinct task ids of its done task rows, role reviews (`role-<key>`) left out. */
export function tasksDoneOf(steps) {
  const ids = new Set();
  for (const s of Array.isArray(steps) ? steps : []) {
    if (s && s.kind === 'task' && s.status === 'done' && s.taskId != null && !/^role-/.test(String(s.taskId))) ids.add(String(s.taskId));
  }
  return ids.size;
}

/** C7: the files row of a git run, the Diff badge's count (new and changed files, a Folder member's left out) and its
 *  lines; null with no results summary. */
export function resultFiles(results, folderMembers) {
  const sum = gitOnlyResults(results, folderMembers.map((x) => x.memberKey))?.summary;
  return sum ? { n: (sum.filesNew || 0) + (sum.filesChanged || 0), added: sum.linesAdded, removed: sum.linesRemoved } : null;
}

function rdSheetGroup(title, rows) {
  const g = document.createElement('div');
  g.className = 'rd-sgroup';
  const h = document.createElement('div');
  h.className = 'rd-slabel';
  h.textContent = title;
  const list = document.createElement('div');
  list.className = 'rd-slist';
  list.append(...rows);
  g.append(h, list);
  return g;
}

export function createPageParts({ deps }) {
  const {
    openAddToGroup, runs, historyDetail, hdCurrentRecord, groupHomeOf, paintRdStatus, paintHdHead, releaseCheckoutFlow, stepModelByNode, modelById,
  } = deps;

  /** D18, run 3 D8: the Details strip's Group cell. A run in a group has none: the split view's breadcrumb names its place
   *  and links the group page (paintRunPlace). A run in no group reads "None" and offers Add (run page restyle run 08, C9)
   *  at Advanced; the cell hides below it. */
  function paintGroupLine(el, pipelineId, title, home) {
    if (!el) return;
    const row = el.closest('.rd-kv-row') || el;
    const dt = row.querySelector('.rd-kv-k');
    if (dt) dt.textContent = 'Group';
    // Empty, not only hidden: syncFacts re-derives each row's hidden from its dd's content.
    if (home || !pipelineId || !levelAtLeast('advanced')) { row.hidden = true; el.dataset.sig = ''; el.replaceChildren(); return; }
    row.hidden = false;
    if (el.dataset.sig === 'add') return;
    el.dataset.sig = 'add';
    const none = Object.assign(document.createElement('span'), { className: 'rd-kv-none', textContent: 'None' });
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn-sm btn-quiet rd-group-add', textContent: 'Add' });
    b.setAttribute('aria-label', 'Add to group');
    b.prepend(icon(document, 'plus', 12));
    b.addEventListener('click', () => openAddToGroup(b, [{ pipelineId, title }]));
    el.replaceChildren(none, b);
  }

  /** The open run page's Group row (and status), repainted after the groups reload or the level changes. */
  function repaintOpenRunGroupLine() {
    if (deps.runDetailState && deps.runDetailState.screen) {
      const r = runs.get(deps.runDetailState.runId);
      if (r) paintRdStatus(deps.runDetailState.screen, r);
    }
    const hd = historyDetail.histDetailState;
    if (hd && hd.screen && hd.record) {
      const home = groupHomeOf(hd.record.id || '');
      paintGroupLine(hd.screen.querySelector('.hd-glance .rd-kv .rd-group-line'), hd.record.id || '', hd.record.title || '', home);
      paintRunPlace(hd.screen, home);
      // s2: the route reads the group; run 07: the row that needs you reads the level (a base conflict's Fix is Advanced).
      if (hd.data) paintHdHead(hd.screen, hdCurrentRecord(hd.record), hd.data);
    }
  }

  // The Local copy row says where the local copy stands and carries Discard / Unlink while a checkout exists, at every
  // level (the Actions tab owns the rest of the controls). `carrier()` is the current History record. `kept`: the row of a
  // list the caller just rebuilt, reused while it still says the same (D14).
  function paintActionsRowValue(screen, checkout, canTry, carrier, kept = null) {
    const list = screen && screen.querySelector('.rd-result .rd-slist');
    if (!list) return;
    const text = checkoutRowValue(checkout, { when: whenLabel, canTry });
    let plain = list.querySelector('.rd-srow-checkout');
    if (!plain && kept) { list.appendChild(kept); plain = kept; }
    const members = (checkout && checkout.members) || [];
    if (!members.length) { if (plain) plain.remove(); return; }
    const sig = `${text}|${members.map((m) => `${m.projectKey}:${m.external === true}`).join(',')}`;
    if (plain && plain.dataset.sig === sig) return;              // same nodes across repaints
    const row = rdSheetRow({ label: text });
    row.classList.add('rd-srow-checkout');
    row.dataset.needsGit = '';
    row.dataset.sig = sig;
    const acts = document.createElement('span');
    acts.className = 'rd-srow-acts';   // wraps: a workspace's "Discard <member>" buttons must fit a 375px card
    const many = members.length > 1;
    for (const m of members) {
      const external = m.external === true;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-sm';
      b.textContent = `${external ? 'Unlink' : 'Discard'}${many ? ` ${memberLabel(m.projectKey)}` : ''}`;
      b.addEventListener('click', () => releaseCheckoutFlow(b, carrier(),
        { projectKey: m.projectKey || null, external, dir: m.worktreeDir || '', branch: m.branch || null }));
      acts.appendChild(b);
    }
    row.appendChild(acts);
    if (plain) plain.replaceWith(row); else list.appendChild(row);
  }

  // The bar repeats the run's name only once the page title has scrolled under it
  // (CSS: [data-title-out]). One observer per page kind; a new screen replaces the old.
  const pageTitleWatch = { rd: null, hd: null };

  function watchPageTitle(screen, kind) {
    if (pageTitleWatch[kind]) { pageTitleWatch[kind].disconnect(); pageTitleWatch[kind] = null; }
    const h = screen && screen.querySelector('.rd-title, .hd-title');   // the Details header's: the card's own title is hidden
    if (!h || typeof IntersectionObserver !== 'function') return;
    const io = new IntersectionObserver(([e]) => {
      if (!e) return;
      const bar = screen.querySelector('.rd-bar, .hd-bar');
      const under = bar ? bar.getBoundingClientRect().bottom : 0;
      screen.dataset.titleOut = !e.isIntersecting && e.boundingClientRect.bottom <= under + 1 ? '1' : '';
    }, { rootMargin: '-64px 0px 0px 0px' });
    io.observe(h);
    pageTitleWatch[kind] = io;
  }

  /** Run page restyle (C6): the Now card's model words per node id, from stepModelByNode: who decides when the tool picks
   *  (stepModelPillHtml's words without its "Default · "), else the model's catalogue label (its id when the catalogue
   *  does not know it); '' for a node with neither. */
  function nowModelLabels(stepper, runEngine, steps) {
    const out = {};
    for (const [id, sel] of Object.entries(stepModelByNode(stepper, runEngine || 'claude', steps))) {
      out[id] = sel.decides ? `${sel.tool || 'Claude Code'} decides` : sel.model ? (modelById(sel.model)?.label || sel.model) : '';
    }
    return out;
  }

  return { paintGroupLine, repaintOpenRunGroupLine, paintActionsRowValue, watchPageTitle, nowModelLabels };
}
