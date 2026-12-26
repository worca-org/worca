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

export function rdCheckoutGroup() { return rdSheetGroup('Local copy', []); }

export function paintPageHead(glance, title) {
  if (!glance) return;
  const h = glance.querySelector('.rd-page-title');
  if (h && h.textContent !== title) h.textContent = title;
  if (h && h.title !== title) h.title = title;
}

export function stateLineChips(screen) {
  const line = screen && screen.querySelector(':is(.rd-header,.hd-header) > .run-state-line');
  return line ? stateLineParts(line).chips : null;
}

export function paintRunKindChip(meta, mode) {
  if (!meta) return;
  for (const c of [...meta.children]) if (c.classList.contains('kind-chip')) c.remove();
  const chip = kindChip(document, RUN_KIND_CHIP[mode]);
  if (chip) meta.appendChild(chip);
}

export function barIntoHeader(screen) {
  const end = screen.querySelector(':scope > :is(.rd-bar,.hd-bar) > .rd-bar-end');
  const row = screen.querySelector('.rd-row1, .hd-row1');
  if (end && row) row.appendChild(end);
}

export function paintResultCard(card, o) {
  const model = resultModel(o);
  paintRovResult(card, { ...model, hidden: model.hidden || !model.rows.length });
}

export function tasksDoneOf(steps) {
  const ids = new Set();
  for (const s of Array.isArray(steps) ? steps : []) {
    if (s && s.kind === 'task' && s.status === 'done' && s.taskId != null && !/^role-/.test(String(s.taskId))) ids.add(String(s.taskId));
  }
  return ids.size;
}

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

  function paintGroupLine(el, pipelineId, title, home) {
    if (!el) return;
    const row = el.closest('.rd-kv-row') || el;
    const dt = row.querySelector('.rd-kv-k');
    if (dt) dt.textContent = 'Group';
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
      if (hd.data) paintHdHead(hd.screen, hdCurrentRecord(hd.record), hd.data);
    }
  }

  function paintActionsRowValue(screen, checkout, canTry, carrier, kept = null) {
    const list = screen && screen.querySelector('.rd-result .rd-slist');
    if (!list) return;
    const text = checkoutRowValue(checkout, { when: whenLabel, canTry });
    let plain = list.querySelector('.rd-srow-checkout');
    if (!plain && kept) { list.appendChild(kept); plain = kept; }
    const members = (checkout && checkout.members) || [];
    if (!members.length) { if (plain) plain.remove(); return; }
    const sig = `${text}|${members.map((m) => `${m.projectKey}:${m.external === true}`).join(',')}`;
    if (plain && plain.dataset.sig === sig) return;
    const row = rdSheetRow({ label: text });
    row.classList.add('rd-srow-checkout');
    row.dataset.needsGit = '';
    row.dataset.sig = sig;
    const acts = document.createElement('span');
    acts.className = 'rd-srow-acts';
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

  const pageTitleWatch = { rd: null, hd: null };

  function watchPageTitle(screen, kind) {
    if (pageTitleWatch[kind]) { pageTitleWatch[kind].disconnect(); pageTitleWatch[kind] = null; }
    const h = screen && screen.querySelector('.rd-title, .hd-title');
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

  function nowModelLabels(stepper, runEngine, steps) {
    const out = {};
    for (const [id, sel] of Object.entries(stepModelByNode(stepper, runEngine || 'claude', steps))) {
      out[id] = sel.decides ? `${sel.tool || 'Claude Code'} decides` : sel.model ? (modelById(sel.model)?.label || sel.model) : '';
    }
    return out;
  }

  return { paintGroupLine, repaintOpenRunGroupLine, paintActionsRowValue, watchPageTitle, nowModelLabels };
}
