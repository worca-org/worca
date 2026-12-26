import { nodeLabel } from '../run-glance.mjs';
import { isFolderRun, isNoProjectRun, NO_PROJECT_KEY, projectKind, workModeOf } from '../run-kind.mjs';
import { changesCounts } from '../folder-changes.mjs';
import { ledgerRows } from '../../../src/shared/run-steps.mjs';
import { openQuestion } from '../../../src/shared/run-status.mjs';
import { memberCostUsd, runItemRow } from '../runs-list.mjs';
import { memberPrsOf } from './run-prs.mjs';
import { runCostKnown } from '../../../src/shared/engine-switch.mjs';
import { baseRowNote } from '../base-check.mjs';
import { scheduleHref } from '../scheduled-runs/schedule-links.mjs';
import { flagOn } from '../flags.mjs';
import { gitOn } from '../git-gate.mjs';
import { resumeTicketOf } from '../limit-notice.mjs';
import { projectName } from '../page-util.mjs';
import { isGraphRun, isTerminalStatus, RD_TERMINAL } from './step-model.mjs';

export function histGroupName(p) {
  return (p.target === 'workspace' && p.workspaceName) || p.projectName || p.projectKey || '(unknown project)';
}

export function runsRoundOf(r, h = null) {
  const m = (r && r.branch && typeof r.branch === 'object' && r.branch.roundOf) || (h && h.roundOf) || null;
  return m && m.pipelineId && Number.isInteger(m.round) && m.round >= 2 ? m : null;
}
const CHAIN_MEMBER_STATUS = { done: 'done', failed: 'error', current: 'running' };
const prVerdictKnown = (pr) => pr.checks !== undefined || pr.mergeable !== undefined || pr.reviewDecision !== undefined;
export function runPrFor(h, stored) {
  if (h && h.pr && typeof h.pr === 'object' && (h.pr.url || h.pr.number != null)) return h.pr;
  if (!stored || (!stored.url && stored.number == null)) return null;
  const open = !['MERGED', 'CLOSED'].includes(String(stored.state || '').toUpperCase());
  return open && !prVerdictKnown(stored) ? { ...stored, pending: true } : stored;
}
function withPrBase(pr, m) {
  const base = (m.pr && m.pr.base) || m.prBase || '';
  const url = (m.pr && m.pr.url) || m.prUrl || '';
  // Why: Another pull request's base here would make the whole group read Merged when it is not.
  return pr && base && !pr.base && (!pr.url || !url || pr.url === url) ? { ...pr, base } : pr;
}
const memberLivePr = (x, m) => (x && x.pr && withPrBase(x.pr, m) !== x.pr ? { ...x, pr: withPrBase(x.pr, m) } : x);
const withChainPr = (x, m) => (x && !x.pr && m.prUrl && isTerminalStatus(x.status) ? { ...x, pr: runPrFor(null, { url: m.prUrl }) } : x);

export const modelWorkMode = (...xs) => (xs.some((x) => x && isNoProjectRun(x)) ? 'none' : xs.map(workModeOf).find((m) => m !== 'git') || 'git');
export const mergeBackFactsOf = (h) => (h && h.sameAsSource === true && h.mergeBack
  ? { sameAsSource: true, sourceBranch: h.sourceBranch || null, mergeBack: h.mergeBack } : {});

export function createRunItems({ deps }) {
  const {
    state, chatDeps, personShown, activeNodes, runDecorFor, limitRowNote, isLingering, rdModelRun, glancePrInput,
    rdHistoryRecord, rdFolderChanges, latestPipelineRun, prStateOf, hasWsMembers,
  } = deps;

  const memoFor = (id) => { if (!deps.runsUi.memos.has(id)) deps.runsUi.memos.set(id, {}); return deps.runsUi.memos.get(id); };
  function runsGroupFor({ pipelineId = '', projectDir = '', workspaceId = '', projectKey = '', workMode = '' } = {}) {
    if (workMode === 'none' || projectKey === NO_PROJECT_KEY) return { key: NO_PROJECT_KEY, name: 'No project' };
    const rows = Array.isArray(deps.historyCache.historyAll) ? deps.historyCache.historyAll : [];
    const byId = pipelineId ? rows.find((p) => p && p.id === pipelineId && p.projectKey) : null;
    if (byId) return { key: byId.projectKey, name: histGroupName(byId) };
    if (workspaceId) {
      const key = `workspaces/${workspaceId}`;
      const row = rows.find((p) => p && p.projectKey === key);
      const w = (state.workspaces || []).find((x) => x && x.id === workspaceId);
      return { key, name: row ? histGroupName(row) : ((w && w.name) || workspaceId) };
    }
    const proj = (state.projects || []).find((p) => p && p.key && (projectKey ? p.key === projectKey : p.path === projectDir));
    if (proj) {
      const row = rows.find((p) => p && p.projectKey === proj.key);
      return { key: proj.key, name: row ? histGroupName(row) : (proj.name || projectName(proj.path)) };
    }
    const byDir = projectDir ? rows.find((p) => p && p.projectDir === projectDir && p.projectKey && p.target !== 'workspace') : null;
    if (byDir) return { key: byDir.projectKey, name: histGroupName(byDir) };
    if (projectKey) return { key: projectKey, name: projectKey };
    return { key: projectDir ? `dir:${projectDir}` : '', name: projectDir ? projectName(projectDir) : '(unknown project)' };
  }
  function projectKindForKey(key) {
    return projectKind((state.projects || []).find((p) => p && p.key === key));
  }
  const runsPersonKey = (v) => { const n = personShown(v); return n ? n.toLowerCase() : ''; };
  function runsStepWord(r) {
    if (!isGraphRun(r)) return '';
    const list = activeNodes(r);
    if (list.length > 1) return `${list.length} agents`;
    return list.length === 1 ? String(list[0].label || '') : '';
  }
  function runsLiveItem(r) {
    const pq = openQuestion(r);
    const g = runsGroupFor({ pipelineId: r.pipelineId || '', projectDir: r.projectDir || '', workspaceId: r.kind === 'workspace-run' ? (r.workspaceId || '') : '', workMode: workModeOf(r) });
    const terminal = RD_TERMINAL.includes(r.status);
    const rec = terminal && r.pipelineId ? rdHistoryRecord(r) : null;
    const failed = r.status === 'error' ? ledgerRows(r).filter((x) => x.status === 'error').pop() : null;
    const prog = isGraphRun(r) ? runDecorFor(r).stageProgress : null;
    const folder = isFolderRun(r); const fch = folder && terminal ? rdFolderChanges(r) : null; const ffc = changesCounts(fch);
    return {
      runId: r.runId, pipelineId: r.pipelineId || '', title: r.title, status: r.status,
      ask: pq != null ? { kind: pq.kind || '', step: pq.nodeId && r.stepper ? nodeLabel(r.stepper, pq.nodeId) : '' } : null,
      pauseReason: r.pauseReason || '', limitEngine: r.limitEngine || null, limitNote: limitRowNote(r), unread: isLingering(r),
      step: r.status === 'running' && pq == null ? (prog && prog.text ? prog.text : runsStepWord(r)) : '',
      progress: prog && !RD_TERMINAL.includes(r.status) ? { fraction: prog.fraction, tone: prog.tone } : null,
      failedStep: failed && failed.nodeId ? nodeLabel(r.stepper, failed.nodeId) : '',
      startedAt: r.startedAt, groupKey: g.key, groupName: g.name, groupKind: isNoProjectRun(r) ? 'none' : projectKindForKey(g.key), by: runsPersonKey(r.startedBy),
      pr: terminal ? glancePrInput(rec) : null,
      checks: rec && typeof rec.checks === 'number' ? rec.checks : null,
      ...(folder ? { changes: terminal ? { state: (fch && fch.state) || 'pending' } : null } : {}),
      files: folder ? (ffc ? ffc.total : null) : (rec && typeof rec.files === 'number' ? rec.files : null),
      tags: r.tags || [],
      labels: flagOn('runLabels') ? (r.labels || []) : [],
      roundOf: runsRoundOf(r, r.pipelineId ? histOf(r.pipelineId) : null),
      run: rdModelRun(r), memo: memoFor(r.pipelineId || r.runId),
      cost: runCostKnown(r.runEngine, r.runEngines) !== 'none' ? memberCostUsd(r.totalCostUsd, rec && rec.totalCostUsd) : null,
    };
  }
  let memberIndexFor = null;
  let memberIndex = new Map();
  function groupMemberFor(pid) {
    if (!pid) return null;
    if (memberIndexFor !== state.runGroups) {
      memberIndexFor = state.runGroups;
      memberIndex = new Map();
      for (const g of state.runGroups || []) {
        for (const m of [...(g.members || []), ...(g.planning ? [g.planning] : [])]) {
          if (m && m.pipelineId) memberIndex.set(m.pipelineId, { m, stored: g.cost && g.cost.byPipeline ? g.cost.byPipeline[m.pipelineId] : undefined });
        }
      }
    }
    return memberIndex.get(pid) || null;
  }
  const storedPrOf = (pid) => { const x = groupMemberFor(pid); return x && x.m.pr && typeof x.m.pr === 'object' ? x.m.pr : null; };
  let histIndex = { list: null, byId: new Map() };
  const histOf = (pid) => {
    if (!pid) return null;
    const list = deps.historyCache.historyAll || [];
    if (histIndex.list !== list) {
      const byId = new Map();
      for (const p of list) if (p && p.id && !byId.has(p.id)) byId.set(p.id, p);
      histIndex = { list, byId };
    }
    return histIndex.byId.get(pid) || null;
  };
  function memberRun(m) {
    const h = histOf(m.pipelineId);
    const facts = { round: m.round || (h && h.round) || null, watch: m.watch || (h && h.watch) || null };
    if (h) return { status: h.status, pauseReason: h.pauseReason, pr: withPrBase(runPrFor(h, m.pr || (m.prUrl ? { url: m.prUrl } : null)), m), ...(h.inBase ? { inBase: h.inBase } : {}), ...(h.prUnknown ? { prUnknown: true } : {}), ...(memberPrsOf(h).length ? { memberPrs: memberPrsOf(h) } : {}),
      ...(Number.isFinite(h.elapsedMs) ? { elapsedMs: h.elapsedMs } : Number.isFinite(h.totalActiveMs) && h.totalActiveMs > 0 ? { elapsedMs: h.totalActiveMs } : {}),
      ...(h.status === 'stopped' && h.mtime ? { stoppedAt: h.mtime } : {}), ...(h.limitResetAt ? { limitResetAt: h.limitResetAt } : {}), ...facts };
    if (m.status) return { status: m.status, pr: runPrFor(null, m.pr), ...facts };
    return { status: CHAIN_MEMBER_STATUS[m.state] || 'stopped', pr: withPrBase(runPrFor(null, m.prUrl ? { url: m.prUrl } : null), m), ...facts };
  }

  const loadedTickets = () => (deps.schedulesView.isLoaded() ? deps.schedulesView.tickets() : []);

  function groupProjectAnchor({ members = [] } = {}) {
    const rows = Array.isArray(deps.historyCache.historyAll) ? deps.historyCache.historyAll : [];
    const tickets = loadedTickets();
    for (const c of members) {
      if (!c) continue;
      const pid = c.pipelineId || '';
      if (pid && rows.some((p) => p && p.id === pid && p.projectKey)) return { pipelineId: pid, projectDir: '', workspaceId: '' };
      const r = pid ? latestPipelineRun(pid) : null;
      if (r && r.projectDir) return { projectDir: r.projectDir, workspaceId: r.workspaceId || '' };
      const t = c.ticketId ? tickets.find((x) => x && x.id === c.ticketId) : null;
      if (t && (t.projectDir || t.workspaceId)) return { projectDir: t.projectDir || '', workspaceId: t.workspaceId || '' };
    }
    return null;
  }
  function runsGroupItem({ id, groupKind, title, members, cost = null, stop = null, grow = null, source = null, opens = null }) {
    const histPk = (pid) => (pid ? (((deps.historyCache.historyAll || []).find((p) => p && p.id === pid)) || {}).projectKey || '' : '');
    const items = members.map((m, i) => {
      const r = m.pipelineId ? latestPipelineRun(m.pipelineId) : null;
      const h = histOf(m.pipelineId);
      const run = r ? memberLivePr(withChainPr(rdModelRun(r), m), m) : (m.pipelineId ? memberRun(m)
        : { ticket: { status: m.ticket ? m.ticket.status : 'scheduled', runAt: m.ticket && !m.ticket.after ? m.ticket.runAt : null,
          after: m.after ? { index: m.after } : m.waitsFor && m.waitsFor.title ? { title: m.waitsFor.title } : null,
          held: !!(m.ticket && m.ticket.held),
          ...(groupKind === 'sequence' ? { sequence: true } : {}) } });
      const pk = m.historyKey || m.projectKey || histPk(m.pipelineId);
      const href = r ? `#running/${r.runId}` : m.pipelineId && pk ? `#history/${pk}/${m.pipelineId}`
        : groupKind === 'sequence' ? `#group/${encodeURIComponent(id)}` : m.ticketId ? scheduleHref({ ticketId: m.ticketId }) : '#runs';
      return { position: m.position || i + 1, title: m.title, adhoc: !!m.adhoc, href, pipelineId: m.pipelineId || (r && r.pipelineId) || null,
        ...(m.plans ? { plans: true } : {}),
        ...(m.skipped ? { skipped: true } : {}),
        ...(m.canPr != null ? { canPr: m.canPr } : {}),
        projectKey: m.projectKey || pk || null,
        stacks: m.stacks,
        ticketId: m.ticketId || null, runId: r ? r.runId : '', kind: r ? 'live' : m.pipelineId ? 'hist' : 'sched', run,
        resumesAt: m.pipelineId ? resumeTicketOf(loadedTickets(), m.pipelineId)?.runAt || null : null,
        roundOf: m.pipelineId ? runsRoundOf(r, h) : null,
        memo: memoFor(m.pipelineId || m.ticketId || `${id}:${i}`),
        startedAt: (r && r.startedAt) || (h && h.startedAt) || null,
        endedAt: (h && h.mtime) || null,
        cost: memberCostUsd(r && r.totalCostUsd, h && h.totalCostUsd, cost && cost.byPipeline ? cost.byPipeline[m.pipelineId] : undefined) };
    });
    const first = members[0] || {};
    let g = runsGroupFor({ pipelineId: first.pipelineId || '', projectDir: first.projectDir || ((first.pipelineId && latestPipelineRun(first.pipelineId)) || {}).projectDir || '', workspaceId: first.workspaceId || '', projectKey: first.projectKey || '' });
    if (g.key === '') { const a = groupProjectAnchor({ members }); if (a) g = runsGroupFor(a); }
    const sig = items.map((x) => x.pipelineId || x.ticketId || '').join(',');
    const liveCost = Object.fromEntries(items.filter((x) => x.kind === 'live' && x.run && typeof x.run.totalCostUsd === 'number')
      .map((x) => [x.pipelineId, x.run.totalCostUsd]));
    return { id, groupKind, title, members: items, groupKey: g.key, groupName: g.name, memo: memoFor(`group:${id}:${sig}`),
      cost, liveCost, costMemo: memoFor(`cost:${id}:${sig}`),
      ...(stop ? { stop } : {}),
      ...(grow ? { grow } : {}),
      ...(source ? { source } : {}),
      ...(opens ? { opens } : {}) };
  }
  function runsGroupItems() {
    const owned = new Set((state.runGroups || []).flatMap((g) => g.members.flatMap((m) => [m.pipelineId && `p:${m.pipelineId}`, m.ticketId && `t:${m.ticketId}`])).filter(Boolean));
    const own = (state.runGroups || []).map((g) => runsGroupItem({ id: g.id, groupKind: g.kind, title: g.title, members: g.members, cost: g.cost || null,
      stop: g.stop || null, grow: g.grow || null, source: g.kind === 'sequence' ? g.sourceBranch || null : null,
      opens: g.kind === 'sequence' && g.pr ? { mode: g.pr.mode, opensItself: g.pr.opensItself === true } : null }));
    const chains = deps.schedulesView.chains()
      .filter((c) => !c.members.some((m) => owned.has(`p:${m.pipelineId}`) || owned.has(`t:${m.ticketId}`)))
      .map((c) => runsGroupItem({ id: c.id, groupKind: 'chain', title: c.title, members: c.members, source: c.source || null }));
    return [...own, ...chains];
  }
  const histRun = (p, st = null) => ({ status: String((p && p.status) || (st && st.status) || '').toLowerCase(),
    pauseReason: (p && p.pauseReason) || '', pr: runPrFor(p, storedPrOf(p && p.id)), ...(p && p.inBase ? { inBase: p.inBase } : {}),
    ...(p && p.prUnknown ? { prUnknown: true } : {}),
    ...(p && p.reviewStop && typeof p.reviewStop.reason === 'string' ? { reviewStop: { reason: p.reviewStop.reason } } : {}),
    ...((p && p.nothingChanged === true) || (st && st.nothingChanged === true) ? { nothingChanged: true } : {}),
    ...(memberPrsOf(p).length ? { memberPrs: memberPrsOf(p) } : {}), ...mergeBackFactsOf(p),
    round: (p && (p.round || p.roundOf)) || null, branch: (st && st.branch) || null, watch: (p && p.watch) || null,
    ...((p && p.resumable === false) || (st && st.resumable === false) ? { resumable: false } : {}),
    ...(modelWorkMode(p, st) !== 'git' ? { workMode: modelWorkMode(p, st) } : {}),
    ...((p && p.changes) || (st && st.changes) ? { changes: (p && p.changes) || st.changes } : {}),
    ...(gitOn() ? {} : { gitChrome: false }),
    ...(st && st.stepper ? { stepper: st.stepper, steps: st.steps || [], active: [], endReached: !!st.endReached,
      tokens: st.tokens || {}, progressFacts: st.progressFacts || null, wireDeliveries: st.wireDeliveries || {} } : {}) });
  let histItemBuilds = 0;
  function runsHistItem(p) {
    histItemBuilds++;
    const folder = isFolderRun(p); const fc = folder ? changesCounts(p.changes) : null;
    return {
      id: p.id, projectKey: p.projectKey, title: p.title, status: p.status, pauseReason: p.pauseReason,
      limitEngine: p.limitEngine || null, limitNote: limitRowNote(p),
      startedAt: p.startedAt, mtime: p.mtime, groupName: histGroupName(p), groupKind: isNoProjectRun(p) ? 'none' : projectKindForKey(p.projectKey), by: runsPersonKey(p.startedBy),
      pr: glancePrInput(p),
      archived: !!p.archived,
      roundOf: p.roundOf || null,
      mock: p.mock === true,
      ...(p.resumable === false ? { resumable: false } : {}),
      checks: typeof p.checks === 'number' ? p.checks : null,
      changes: folder ? { state: (p.changes && p.changes.state) || 'pending' } : null,
      files: folder ? (fc ? fc.total : null) : (typeof p.files === 'number' ? p.files : null),
      base: gitOn() && (hasWsMembers(p) || !deps.BASE_PR_FINAL.has(prStateOf(p.pr))) ? baseRowNote(p.baseCheck) : '',
      tags: p.tags || [],
      labels: flagOn('runLabels') ? (p.labels || []) : [],
      run: histRun(p),
      cost: runCostKnown(p.runEngine, p.runEngines) !== 'none' ? (p.totalCostUsd ?? null) : null,
    };
  }
  const keptItems = new WeakMap();
  function runsHistItems(rows) {
    const facts = [state.projects, state.runGroups, state.ghAvailable, state.adoAvailable, deps.viewer.shared, gitOn(), flagOn('runLabels')];
    const kept = keptItems.get(rows);
    if (kept && kept.facts.every((f, i) => f === facts[i]) && kept.limited.every(([p, note]) => limitRowNote(p) === note)) return kept.items;
    const items = rows.filter(Boolean).map(runsHistItem);
    const limited = rows.filter((p) => p && p.pauseReason === 'usage_limit').map((p) => [p, limitRowNote(p)]);
    keptItems.set(rows, { facts, limited, items });
    return items;
  }
  function afterInGroup(a) {
    for (const g of state.runGroups || []) {
      const m = (g.members || []).find((x) => (a.pipelineId && x.pipelineId === a.pipelineId) || (a.id && (x.ticketId === a.id || x.pipelineId === a.id)));
      if (m) return { group: g.title, index: m.position };
    }
    return {};
  }
  function runsSchedItem(t) {
    const g = runsGroupFor({ projectDir: t.projectDir || '', workspaceId: t.workspaceId || '', projectKey: t.projectKey || '' });
    return { id: t.id, scheduleId: t.scheduleId || '', title: t.title, status: t.status, after: t.after ? { ...t.after, ...afterInGroup(t.after) } : null,
      queued: !!t.queued, retryAt: t.retryAt || null, runAt: t.runAt, createdAt: t.createdAt || null,
      groupKey: g.key, groupName: g.name, by: runsPersonKey(t.createdBy) };
  }

  function wire() {
    chatDeps.chatRunRows = (refs) => (Array.isArray(refs) ? refs : []).map((ref) => {
      const live = (ref.pipelineId && latestPipelineRun(ref.pipelineId)) || (ref.runId && deps.runs.get(ref.runId)) || null;
      if (live) return runItemRow({ live: runsLiveItem(live) });
      const h = histOf(ref.pipelineId || '');
      return h ? runItemRow({ hist: runsHistItem(h) }) : null;
    });
  }

  return {
    memoFor, runsGroupFor, runsLiveItem, storedPrOf, histOf, runsGroupItem, runsGroupItems, histRun, runsHistItems,
    runsSchedItem, wire,
    get histItemBuilds() { return histItemBuilds; },
  };
}
