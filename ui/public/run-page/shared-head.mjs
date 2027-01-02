import { lineSteps, runLine } from '../../../src/shared/run-line.mjs';
import { runModel } from '../../../src/shared/run-model.mjs';
import { ENDED_SET } from '../../../src/shared/run-status.mjs';
import {
  mergeBackWhy, routeGroupOf, pushLabel, landingOf, prRef, headModel, headSplit, routeModel, renderHeadButtons, renderRoute, routeLabelId,
  prMenuItems, canResolvePr, showsFixConflicts,
} from '../run-head.mjs';
import { knownPrExempt, knownPrAuto, prAutoOutcome } from '../pr-auto-view.mjs';
import { currentLevel } from '../ui-level.mjs';
import { memberNamesOf, hdRetainedFor } from '../history/retained-work.mjs';
import { hasWsMembers, histWsMembers } from '../history/pr-eligible.mjs';
import { lineCache, paintRunLine } from '../run-line.mjs';
import { copyFromButton } from '../copy-button.mjs';
import { paintStateLine, stageBarOf } from '../run-status-card.mjs';
import { paintProgressBar } from '../run-progress-bar.mjs';
import { paintRovHeadline } from '../run-overview.mjs';
import { isGitRun } from '../run-kind.mjs';
import { changesCounts, applyBarModel } from '../folder-changes.mjs';
import { pageModel } from '../run-page-head.mjs';
import { gitOn } from '../git-gate.mjs';
import { hdChangesOf, hdRunOf, hdWorkMode } from '../history/history-detail.mjs';
import { hdCanTry } from '../history/saved-actions.mjs';
import { splitDateStamp } from '../history/detail-head.mjs';
import { hdBaseMembers } from '../history/base-check-item.mjs';
import { projectName } from '../page-util.mjs';
import { baseCheckModel } from '../base-check.mjs';
import { toggleMenu, openMenu } from '../workflows/menu.mjs';
import { RD_TERMINAL } from '../runs/step-model.mjs';
import { refusalText } from '../http.mjs';
import { groupPrList } from '../group-page.mjs';
import { notify } from '../feedback.mjs';
import { PR_STATUS_STALE_MS, prStatusKey, prScopeBody } from './pr-status.mjs';
import { paintPrCta } from './pr-button.mjs';

function lineEndOf(f, head) {
  if (head.key === 'live') return null;
  const pushed = f.pushState && f.pushState.state === 'pushed' ? pushLabel(f.pushState) : '';
  return { key: head.key, line: (head.status && head.status.line) || f.m.line || '', base: landingOf(f),
    prBase: f.base || landingOf(f), pr: f.pr && f.pr.url ? { ref: prRef(f.pr), href: f.pr.url } : null, pushed };
}

const BRANCH_ACTIONS = Object.freeze({ 'base-update': 'update-branch', 'base-recheck': 'base-check', 'base-pipeline': 'resolve-pipeline', 'base-terminal': 'resolve-terminal' });

async function copyPrLink(url) {
  try { await navigator.clipboard.writeText(url); notify({ tone: 'ok', title: 'PR link copied' }); }
  catch { notify({ tone: 'err', title: 'Could not copy the link' }); }
}

export function createSharedHead({ deps }) {
  const {
    mergeBackHolderName, histOf, recHasNoRemote, histPrEligible, syncBar, syncChipsWaiters, refreshSyncChips, groupHomeOf, glancePrInput,
    prStatusCache, headPrStatus, ensurePrStatus, state, localStorage, paintRunNeed, memoFor, histRun, historyDetail, hdPipelineRun, hdModelRun,
    hdBaseAction, hdGoDetails, hdCurrentRecord, openPublishModal, historyCache, rdModelRun, paintRunTagLine, rovNeedFacts, rovNeedHandlers,
    tryFactsOf, baseCheckItem, hdBaseNeedsLine, hdBaseMsgs, runs, mergeBackText, folderApplyFlow, folderDiscardFlow, pushSourceFlow,
    openProjectGitModal, openReportModal, showViewer, togglePrWatch, resolvePrFlow, tryItFlow, tryStartFlow, tryStopFlow,
  } = deps;

  function notMergedWhyOf(rec) {
    const m = rec && rec.sameAsSource && Array.isArray(rec.mergeBack?.members) ? rec.mergeBack.members.find((x) => x && x.merged === false) : null;
    return m ? mergeBackWhy(m, { holder: mergeBackHolderName(m) }) : '';
  }

  function headFactsOf(screen, rec, { m, mode, gitChrome, folder, canTry, tryIt = null, kept, repaint, liveSource = '', liveBranch = '', pipelineId = '', published = null, baseLine = null, run = null, lineFacts = [], nothingChanged = false, branchGone = false }) {
    if (!syncBar.syncChipsLoaded && rec && rec.target !== 'workspace' && typeof repaint === 'function') { syncChipsWaiters.add(repaint); refreshSyncChips(); }
    const ws = !!rec && rec.target === 'workspace' && hasWsMembers(rec);
    const own = !ws && rec && rec.pr && typeof rec.pr === 'object' && rec.pr.url ? rec.pr : null;
    const open = !!own && String(own.state || '').toUpperCase() === 'OPEN';
    const scope = own && String(own.state || '').toUpperCase() !== 'CLOSED'
      ? { id: rec.id, projectKey: rec.projectKey, checks: open } : null;
    const prStatus = headPrStatus(screen, scope, repaint);
    const names = memberNamesOf(rec);
    const memberScope = (x) => ({ id: rec.id, projectKey: rec.projectKey, memberKey: x.memberKey });
    if (ws) {
      for (const x of histWsMembers(rec)) {
        if (!x.pr || String(x.pr.state || '').toUpperCase() !== 'OPEN') continue;
        const hit = prStatusCache.get(prStatusKey(memberScope(x)));
        if (!hit || Date.now() - hit.at > PR_STATUS_STALE_MS) void ensurePrStatus(memberScope(x)).then((st) => { if (st && st !== hit && screen.isConnected) repaint(); });
      }
    }
    const source = (rec && rec.sourceBranch) || liveSource || '';
    const home = groupHomeOf((rec && rec.id) || pipelineId);
    const group = routeGroupOf(home, { sourceBranch: source, histOf });
    const prExempt = knownPrExempt((rec && rec.id) || pipelineId);
    const prAuto = knownPrAuto((rec && rec.id) || pipelineId);
    const mergedIn = m && m.pr && m.pr.inBase && rec && rec.inBase ? rec.inBase.base : '';
    return {
      m, mode, gitChrome, folder, canTry, tryIt, kept, level: currentLevel(),
      workspace: ws ? { members: histWsMembers(rec).map((x) => ({
        key: x.memberKey, name: (names && names[x.memberKey]) || String(x.projectKey || x.memberKey).replace(/-[0-9a-f]{8}$/, ''),
        pr: x.pr && typeof x.pr === 'object' ? x.pr : null,
        prStatus: prStatusCache.get(prStatusKey(memberScope(x))) || null,
        branch: x.branch || '', target: x.sourceBranch || '', affected: x.affected !== false })) } : null,
      base: (prStatus && prStatus.base) || source,
      source,
      branch: (rec && rec.branch) || liveBranch || '',
      group,
      groupPending: !group && routeGroupsPending(),
      pr: own, prInput: glancePrInput(rec), prStatus, watch: (rec && rec.watch) || null,
      prExempt,
      prAuto, prOutcome: prAutoOutcome(prAuto),
      mock: !!(rec && rec.mock),
      canCreatePr: !!rec && prExempt !== 'verify' && histPrEligible(rec) && !(own && open) && !recHasNoRemote(rec),
      noRemote: !!rec && recHasNoRemote(rec),
      mergedIn,
      push: !mergedIn && !!rec && !!rec.sameAsSource && rec.target !== 'workspace' && rec.mergeBack?.merged === true && !!rec.sourceBranch,
      notMergedBack: !mergedIn && !!rec && !!rec.sameAsSource && rec.mergeBack?.merged === false,
      notMergedWhy: notMergedWhyOf(rec),
      pushState: (rec && rec.push) || null,
      published: ws ? null : published, baseLine: ws ? null : baseLine,
      nothingChanged: !ws && ((!!rec && rec.nothingChanged === true) || nothingChanged), branchGone: !ws && branchGone,
      run, pipelineId,
      lineFacts,
    };
  }

  let routeChainsSettled = false;

  function routeGroupsPending() {
    return !state.runGroupsLoaded || !(deps.schedulesView.isLoaded() || routeChainsSettled);
  }

  const runLines = lineCache();
  const lineGraphs = new WeakMap();

  function lineGraphOf(stepper) {
    if (!stepper || typeof stepper !== 'object') return lineSteps(stepper);
    let g = lineGraphs.get(stepper);
    if (!g) lineGraphs.set(stepper, (g = lineSteps(stepper)));
    return g;
  }

  function runLineFor(f, head) {
    const run = f && f.run;
    if (!run) return null;
    const graph = lineGraphOf(run.stepper);
    const end = lineEndOf(f, head);
    const rows = Array.isArray(run.steps) ? run.steps : [];
    const last = rows.length ? rows[rows.length - 1] : null;
    const sig = JSON.stringify([graph.key, rows.length, last ? last.executionId : null, last ? last.status : null,
      run.status, f.m.state, !!f.m.prNeeds, f.m.line, end]);
    const id = f.pipelineId || run.pipelineId || run.runId || '';
    return runLines.get(id, run._decorSeq || 0, sig, () => runLine({ run, model: f.m, end, graph }));
  }

  function paintRunHead(screen, f, h) {
    const head = headModel(f);
    const runLineNow = runLineFor(f, head);
    const legacy = !runLineNow || !runLineNow.steps.length;
    const m = head.status ? { ...f.m, ...head.status, lineSaysState: false } : f.m;
    const route = routeModel(f);
    const home = screen.querySelector('.rd-sheet-head');
    const root = screen.closest('.rd, .hd');
    const line = root?.querySelector('.run-state-line');
    paintStateLine(line, m, { stageBar: stageBarOf(m), rest: true, facts: f.lineFacts,
      ...(legacy ? {} : { where: runLineNow.at ? runLineNow.at.label : '' }) });
    paintRunLine(screen.querySelector('.rov-lead > .rov-line'), legacy ? null : runLineNow);
    paintRovHeadline(screen.querySelector('.rov-lead'), { state: f.m.state, tone: legacy ? '' : runLineNow.tone,
      headline: legacy ? { title: f.m.word, sub: '', href: '' } : runLineNow.headline });
    const oldBar = screen.querySelector('.rov-lead > .rov-oldbar');
    paintProgressBar(oldBar, legacy && stageBarOf(m) ? m.progress : null, { pulse: !!m.pulse, still: !!m.still });
    if (oldBar && screen.classList.contains('rd')) {
      if (!oldBar.hidden && !oldBar.hasAttribute('tabindex')) { oldBar.tabIndex = 0; oldBar.setAttribute('aria-label', 'Run progress'); }
      else if (oldBar.hidden && oldBar.hasAttribute('tabindex')) { oldBar.removeAttribute('tabindex'); oldBar.removeAttribute('aria-label'); }
    }
    const group = root ? root.querySelector('.rd-bar-result') : null;
    const slot = group ? group.querySelector(':scope > .rd-pr-slot') : null;
    const c = head.cta;
    if (!c) paintPrCta(slot, { state: 'none' });
    else if (c.state === 'create') paintPrCta(slot, { state: 'create', cls: h.ctaCls || '', onClick: h.onCreate });
    else if (c.state === 'push') paintPrCta(slot, { state: 'push', cls: 'hd-g-push', label: c.label, title: c.title, disabled: c.disabled, onClick: () => h.onHead('push', slot.querySelector('[data-rd-cta]')) });
    else paintPrCta(slot, { state: c.state, href: c.href || '', menu: !!c.menu, ws: !!c.ws, label: c.label || '' });
    if (slot) slot._prMenu = (anchor) => h.onMenu(anchor, f);
    const { bar, rest } = headSplit(head);
    renderHeadButtons(group, bar, slot, h);
    if (slot && slot._prMenuOpen) slot._prMenuOpen(f);
    const acts = screen.querySelector('.rd-head-acts');
    renderHeadButtons(acts, rest, null, h);
    const routeHost = screen.querySelector('.rd-route');
    const where = screen.querySelector('.rov-where');
    const title = where && where.querySelector(':scope > .rov-title');
    if (routeHost && title) {
      const id = routeLabelId(routeHost);
      if (title.id !== id) title.id = id;
      if (where.getAttribute('aria-labelledby') !== id) where.setAttribute('aria-labelledby', id);
    }
    renderRoute(routeHost, route, { ...h, storage: localStorage, onCopy: (btn, name) => copyFromButton(btn, name), acts, actsHome: home,
      fold: false, labelEl: title, iconSize: 14 });
    if (home) home.classList.toggle('is-bare', !f.workspace && !!acts && (acts.hidden || acts.parentNode !== home));
    paintRunNeed(screen, f, h);
    return head;
  }

  function paintHdHead(screen, record, data) {
    const glance = screen && screen.querySelector('.hd-glance');
    if (!glance || !record || !data || !data.state) return;
    const st = data.state;
    const mode = hdWorkMode(record, data);
    const workspace = record.target === 'workspace' || st.target === 'workspace';
    const changes = mode === 'folder' && !workspace ? (hdChangesOf(record, data) || { state: 'pending' }) : null;
    const bar = changes ? applyBarModel({ status: st.status, changes }) : null;
    const held = hdRetainedFor(record, st);
    const kept = screen._headKept || null;
    const rec = (historyCache.historyAll || []).find((x) => x && x.id === record.id) || record;
    const m = pageModel(runModel(hdModelRun(rec, data), { memo: memoFor(record.id) }));
    const repaint = () => { if (glance.isConnected && historyDetail.histDetailState && historyDetail.histDetailState.screen === screen) paintHdHead(screen, hdCurrentRecord(record), historyDetail.histDetailState.data || data); };
    const tabRun = hdPipelineRun(rec);
    const run = tabRun && Array.isArray(tabRun.steps) && tabRun.steps.length ? rdModelRun(tabRun) : histRun(rec, st);
    const { day } = splitDateStamp(st.startedAt || record.startedAt || record.mtime);
    const f = headFactsOf(glance, record, {
      m, mode, gitChrome: gitOn() && isGitRun(hdRunOf(record, data)), kept, repaint, pipelineId: record.id, run,
      lineFacts: [mode === 'none' ? '' : projectName(record.projectDir), day],
      folder: bar ? { state: bar.state, total: changesCounts(changes).total, dir: record.projectDir || '' } : null,
      canTry: hdCanTry(record, st, held.retained, held.provisional),
      tryIt: tryFactsOf(rec),
      published: screen._headPublish || null, baseLine: baseLineOf(record, data),
      nothingChanged: st.nothingChanged === true,
      branchGone: !!(st.branch && typeof st.branch === 'object' && st.branch.branchDeleted),
    });
    const now = () => [hdCurrentRecord(record), (historyDetail.histDetailState && historyDetail.histDetailState.screen === screen && historyDetail.histDetailState.data) || data];
    const h = headHandlers(glance, () => hdCurrentRecord(record), { kept, ctaCls: 'hd-g-pr', folderTotal: f.folder ? f.folder.total : 0,
      onCreate: () => { const b = screen.querySelector('.hd-pr'); if (b) b.click(); }, onActions: () => hdGoDetails('actions'),
      branch: {
        publish: () => { const [r, d] = now(); const ms = screen._headPublishMembers || []; if (ms.length) openPublishModal(screen, r, d, ms.filter((x) => x.state !== 'diverged')); },
        base: (action, b) => { const [r, d] = now(); const m = hdBaseMembers(r, d)[0]; if (m) hdBaseAction(screen, r, d, m, action, b); },
      } });
    h.needFacts = (ff) => rovNeedFacts(screen, ff, { record, data });
    h.needHandlers = (ff) => rovNeedHandlers(screen, ff, h);
    paintRunHead(glance, f, h);
    paintRunTagLine(screen, { pipelineId: record.id, projectDir: record.projectDir, workspace: record.target === 'workspace' || st.target === 'workspace',
      get: () => data.state, patch: (p) => Object.assign(data.state, p) });
  }

  function baseLineOf(record, data) {
    const st = (data && data.state) || {};
    if (!gitOn() || record.target === 'workspace' || st.target === 'workspace') return null;
    const status = String(st.status || record.status || '').toLowerCase();
    if (!ENDED_SET.has(status) || !record.id || !isGitRun(hdRunOf(record, data))) return null;
    const m = hdBaseMembers(record, data)[0];
    if (!m || !hdBaseNeedsLine(m)) return null;
    const md = baseCheckModel(m.rec);
    const quiet = ['none', 'up-to-date', 'no-branch'].includes(md.status);
    return { tone: md.tone, label: quiet ? '' : md.label, when: md.when, files: md.files, more: md.more, canUpdate: md.canUpdate, canResolve: md.canResolve,
      fixing: m.fixing, recheck: md.status === 'error' || m.resolving, prOpen: m.prOpen, msg: (baseCheckItem.hdBaseMsgsFor === record.id && hdBaseMsgs.get('')) || null };
  }

  function headHandlers(screen, cur, { onCreate, kept, ctaCls = '', folderTotal = 0, onActions = null, branch = null }) {
    const scopeOf = (memberKey) => { const rec = cur(); return { id: rec.id, projectKey: rec.projectKey, ...(memberKey ? { memberKey } : {}) }; };
    const feed = () => screen.querySelector('.rd-pr-feed');
    return {
      onCreate, ctaCls,
      onHead: (id, b) => {
        const rec = cur();
        if (id === 'ship') return onCreate();
        if (id === 'try') return tryItFlow(rec);
        if (id === 'try-start') return tryStartFlow(rec);
        if (id === 'try-stop') return tryStopFlow(rec);
        if (id === 'try-actions') return onActions && onActions();
        if (id === 'push') return pushSourceFlow(b, rec);
        if (id === 'report') return openReportModal(rec.id);
        if (id === 'how-to-merge') return showViewer('How to merge', mergeBackText(rec));
        if (id === 'merge-local') return !rec.branch || !rec.sourceBranch ? undefined : showViewer('How to merge', `The work is on ${rec.branch}. To land it without a pull request, run this in the project's folder:\n\ngit switch ${rec.sourceBranch} && git merge ${rec.branch}`);
        if (id === 'link-remote') return openProjectGitModal(rec.projectKey, 'link', b);
        if (id === 'fix-conflicts') return resolvePrFlow(b, scopeOf(''), feed());
        if (id === 'discard-kept') return kept && kept.onDiscard(b);
        if (id === 'apply-kept') return kept && kept.onApply(b);
        if (id === 'discard-folder') return folderDiscardFlow({ pipelineId: rec.id, total: folderTotal });
        if (id === 'apply-folder') return folderApplyFlow({ pipelineId: rec.id, opener: b });
        if (id === 'publish') return branch && branch.publish();
        if (BRANCH_ACTIONS[id]) return branch && branch.base(BRANCH_ACTIONS[id], b);
        return undefined;
      },
      onHeadMenu(b, anchor, main) {
        openMenu({ doc: document, anchor, align: 'end', label: b.label,
          items: b.menu.map((it) => ({ label: it.label, icon: it.icon, onSelect: () => this.onHead(it.id, main) })) });
      },
      onMenu: (anchor, f) => {
        const base = f.workspace
          ? f.workspace.members.filter((x) => x.pr && x.pr.url).map((x) => ({ key: x.key, name: x.name, number: x.pr.number, url: x.pr.url,
            open: String(x.pr.state).toUpperCase() === 'OPEN' }))
          : [{ key: '', name: '', number: f.pr.number, url: f.pr.url, open: String(f.pr.state).toUpperCase() === 'OPEN', single: true }];
        const failed = new Set();
        let facts = f;
        const build = () => base.map((p) => {
          const s = p.open ? prStatusCache.get(prStatusKey(scopeOf(p.key))) || null : null;
          const watch = s && s.watch ? s.watch : null;
          const conflicts = p.single ? showsFixConflicts(facts.m, watch) : !!s && s.mergeable === 'CONFLICTING' && canResolvePr(watch);
          return { ...p, watch, conflicts, watchFailed: failed.has(p.key) || !!(s && s.failed) };
        });
        const shape = (prs) => JSON.stringify(prs.map((p) => [!!p.watch, p.conflicts, p.watchFailed]));
        const opts = (prs) => ({ doc: document, anchor, host: anchor.closest('.btn-split'), className: 'btn-split-menu rd-pr-menu',
          label: 'Pull request', items: prMenuItems(prs, { level: currentLevel(),
            onWatch: (p, b) => togglePrWatch(b, scopeOf(p.key), feed()),
            onCopy: (p) => copyPrLink(p.url),
            onOpen: (p) => window.open(p.url, '_blank', 'noopener'),
            onResolve: (p) => resolvePrFlow(anchor, scopeOf(p.key), feed()) }) });
        let shown = build();
        let menu = toggleMenu(opts(shown));
        if (!menu) return;
        const rebuild = (keep) => {
          const next = build();
          if (!menu.el.isConnected || shape(next) === shape(shown)) return;
          if (menu.el.querySelector(keep)) return;
          const had = menu.el.contains(document.activeElement) ? document.activeElement.textContent : null;
          menu = openMenu(opts(next));
          shown = next;
          if (had != null) {
            const back = [...menu.el.querySelectorAll('[role^="menuitem"]')].find((b) => b.textContent === had);
            if (back) back.focus();
          }
        };
        const slot = anchor.closest('.rd-pr-slot');
        if (slot) slot._prMenuOpen = (nf) => { facts = nf; rebuild('.sw-item[title]'); };
        const cold = shown.filter((p) => p.open && !p.watch);
        if (!cold.length) return;
        void Promise.all(cold.map((p) => ensurePrStatus(scopeOf(p.key)).then((s) => { if (!s) failed.add(p.key); })))
          .then(() => rebuild('.sw-item[aria-disabled="true"], .sw-item[title]'));
      },
      onWatch: (el) => { const caret = screen.closest('.rd, .hd')?.querySelector('.rd-bar-result .rd-pr-more'); if (caret) caret.click(); else el.blur(); },
      onCommit: () => showViewer('Commit it yourself', kept ? kept.commands : ''),
      fixRunHref: (pid) => `#history/${cur().projectKey}/${pid}`,
      onFixRun: (e, pid) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        const live = [...runs.values()].find((x) => x.pipelineId === pid && !RD_TERMINAL.includes(x.status));
        if (live) { e.preventDefault(); location.hash = `running/${live.runId}`; }
      },
    };
  }

  function openGroupPrMenu(row, anchor) {
    toggleMenu({ doc: document, anchor, host: anchor.closest('.btn-split'), className: 'btn-split-menu rd-pr-menu', label: 'Pull request',
      items: groupPrMenuItems(row, anchor) });
  }

  function groupPrMenuItems(row, anchor) {
    const prs = groupPrList(row).map((p) => ({ ...p, watch: null,
      scope: { id: p.pipelineId, projectKey: (row.members.find((mb) => mb.pipelineId === p.pipelineId) || {}).projectKey || '' } }));
    const many = prs.length > 1;
    return prMenuItems(prs, { level: currentLevel(),
        onWatch: (p, b) => togglePrWatch(b, p.scope, null),
        onCopy: (p) => copyPrLink(p.url),
        onOpen: (p) => window.open(p.url, '_blank', 'noopener'),
        onResolve: (p) => resolvePrFlow(anchor, p.scope, null),
        ...(many ? {
          onWatchAll: async (open) => {
            const rs = await Promise.all(open.map((p) => fetch('/api/pr/watch', { method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ...prScopeBody(p.scope), watch: true }) }).catch(() => null)));
            notify(rs.every((r) => r && r.ok) ? { tone: 'ok', title: 'Watching every PR' }
              : { tone: 'err', title: rs.includes(null) ? 'Some PRs may not be watched' : 'Could not watch every PR', detail: rs.includes(null) ? refusalText(0) : '' });
          },
          onCopyAll: async (all) => {
            try { await navigator.clipboard.writeText(all.map((p) => p.url).join('\n')); notify({ tone: 'ok', title: 'PR links copied' }); }
            catch { notify({ tone: 'err', title: 'Could not copy the links' }); }
          },
        } : {}) });
  }

  return {
    headFactsOf, paintRunHead, paintHdHead, headHandlers, openGroupPrMenu, get routeChainsSettled() { return routeChainsSettled; },
    set routeChainsSettled(v) { routeChainsSettled = v; },
  };
}
