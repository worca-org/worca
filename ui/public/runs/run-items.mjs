// ui/public/runs/run-items.mjs — the rows of the Runs list as plain items: a live run, a finished one, one that waits for its time, and
// a group with its members.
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

/** A round's marker for the list: a live run's state branch, else its History row's
 *  `roundOf` (rowToHistoryEntry wireRoundOf). null for round 1, a plain run and a malformed marker. */
export function runsRoundOf(r, h = null) {
  const m = (r && r.branch && typeof r.branch === 'object' && r.branch.roundOf) || (h && h.roundOf) || null;
  return m && m.pipelineId && Number.isInteger(m.round) && m.round >= 2 ? m : null;
}
/** A Run-after chain member (scheduler.mjs runChains) has `state` done|current|waiting|failed and `prUrl`, never a
 *  status or a PR object; a /api/run-groups member has the DB `status` and `pr`. Without a live run, the History row
 *  is the best source (its status and its PR state, so a merged member reads Merged, not Ready). */
const CHAIN_MEMBER_STATUS = { done: 'done', failed: 'error', current: 'running' };
const prVerdictKnown = (pr) => pr.checks !== undefined || pr.mergeable !== undefined || pr.reviewDecision !== undefined;
/** A finished run's PR. Its History row's PR wins (clarify); the group member's stored PR (and its stored verdict)
 *  only fills the gap. A stored PR still open with no verdict is `pending`: no chip, never "Ready". */
export function runPrFor(h, stored) {
  if (h && h.pr && typeof h.pr === 'object' && (h.pr.url || h.pr.number != null)) return h.pr;
  if (!stored || (!stored.url && stored.number == null)) return null;
  const open = !['MERGED', 'CLOSED'].includes(String(stored.state || '').toUpperCase());
  return open && !prVerdictKnown(stored) ? { ...stored, pending: true } : stored;
}
/** A group member's PR with the base its group list read for it (a run-groups member's `pr.base`, a chain member's
 *  `prBase`): the History row's PR may predate that read. Only for the same PR. */
function withPrBase(pr, m) {
  const base = (m.pr && m.pr.base) || m.prBase || '';
  const url = (m.pr && m.pr.url) || m.prUrl || '';
  // Why: Another pull request's base here would make the whole group read Merged when it is not.
  return pr && base && !pr.base && (!pr.url || !url || pr.url === url) ? { ...pr, base } : pr;
}
/** A member still in this tab's live map: its PR takes the base too. */
const memberLivePr = (x, m) => (x && x.pr && withPrBase(x.pr, m) !== x.pr ? { ...x, pr: withPrBase(x.pr, m) } : x);
/** A live chain member has no /api/run-groups entry: once it has ended with no History PR, its chain's prUrl fills in. */
const withChainPr = (x, m) => (x && !x.pr && m.prUrl && isTerminalStatus(x.status) ? { ...x, pr: runPrFor(null, { url: m.prUrl }) } : x);

/** A History row as the model's raw run (runsHistItem's `run`, the finished page). A deep link's stub record has no
 *  status yet, so the loaded detail's state fills in. */
/** The work mode the run model reads: a run without a project (its reserved key too), a Folder run, else git. */
export const modelWorkMode = (...xs) => (xs.some((x) => x && isNoProjectRun(x)) ? 'none' : xs.map(workModeOf).find((m) => m !== 'git') || 'git');
/** A History record's merge-back facts for the run model (run-model notMergedBackOf): a run on its source branch whose
 *  merge back was refused reads Needs you on the Runs list, the run page and the badge alike. {} for any other run. */
export const mergeBackFactsOf = (h) => (h && h.sameAsSource === true && h.mergeBack
  ? { sameAsSource: true, sourceBranch: h.sourceBranch || null, mergeBack: h.mergeBack } : {});

export function createRunItems({ deps }) {
  const {
    state, chatDeps, personShown, activeNodes, runDecorFor, limitRowNote, isLingering, rdModelRun, glancePrInput,
    rdHistoryRecord, rdFolderChanges, latestPipelineRun, prStateOf, hasWsMembers,
  } = deps;

  // focusKey: the list's roving Tab stop across repaints, `row:KEY` or `sec:KEY` (list-keys.mjs).
  const memoFor = (id) => { if (!deps.runsUi.memos.has(id)) deps.runsUi.memos.set(id, {}); return deps.runsUi.memos.get(id); };
  // A run's or ticket's project group: its History row's key, else the workspace key,
  // else the registered project (whose key IS its History projectKey — projectHistoryRows),
  // else a History row from the same folder, else the folder itself (an unregistered dir).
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
  // Projects, any way: a Runs list group's kind chip — the registry row's vcs (Git / Folder), '' when unknown.
  function projectKindForKey(key) {
    return projectKind((state.projects || []).find((p) => p && p.key === key));
  }
  const runsPersonKey = (v) => { const n = personShown(v); return n ? n.toLowerCase() : ''; };   // historyPeople()'s key
  // The row's step while running: the active agent, or "N agents" (statusPill says "N agents
  // running", which would read "Running · 3 agents running" in a row). '' before a manifest.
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
      // nodeLabel(null, id) returns the raw node id ("n3 review"): name the step only with a manifest.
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
      roundOf: runsRoundOf(r, r.pipelineId ? histOf(r.pipelineId) : null),   // a round folds into its origin (runs-list buildRunsModel)
      // The run model reads the raw run (runs-list.mjs runModel); its monotonic progress memo is kept per run. A finished
      // run takes its History row's PR (rdModelRun), so it reads In review here as on the run page.
      run: rdModelRun(r), memo: memoFor(r.pipelineId || r.runId),
      // "Cost unknown" for an engine with none. A finished run still live at 0 takes its History row's cost.
      cost: runCostKnown(r.runEngine, r.runEngines) !== 'none' ? memberCostUsd(r.totalCostUsd, rec && rec.totalCostUsd) : null,
    };
  }
  /** The /api/run-groups member (and the group's stored cost) for a pipeline: an index rebuilt when the groups reload. */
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
  // History rows by pipeline id, built once per history list: loads replace historyAll and never splice it, so a new
  // array is the only change the index misses. The first row per id wins, as find() did.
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
    // A member's round / Watch PR facts pass through untouched; the run model words them.
    const facts = { round: m.round || (h && h.round) || null, watch: m.watch || (h && h.watch) || null };
    // A chain member carries its PR as `prUrl` (a shared One PR before History has it), a run-groups member as `pr`.
    if (h) return { status: h.status, pauseReason: h.pauseReason, pr: withPrBase(runPrFor(h, m.pr || (m.prUrl ? { url: m.prUrl } : null)), m), ...(h.inBase ? { inBase: h.inBase } : {}), ...(h.prUnknown ? { prUnknown: true } : {}), ...(memberPrsOf(h).length ? { memberPrs: memberPrsOf(h) } : {}),
      // The group card's time and "Stopped at": the History row's own clock figures (never invented on the member).
      ...(Number.isFinite(h.elapsedMs) ? { elapsedMs: h.elapsedMs } : Number.isFinite(h.totalActiveMs) && h.totalActiveMs > 0 ? { elapsedMs: h.totalActiveMs } : {}),
      ...(h.status === 'stopped' && h.mtime ? { stoppedAt: h.mtime } : {}), ...(h.limitResetAt ? { limitResetAt: h.limitResetAt } : {}), ...facts };
    if (m.status) return { status: m.status, pr: runPrFor(null, m.pr), ...facts };
    return { status: CHAIN_MEMBER_STATUS[m.state] || 'stopped', pr: withPrBase(runPrFor(null, m.prUrl ? { url: m.prUrl } : null), m), ...facts };
  }

  /** The schedules, once read: never a wait for them. */
  const loadedTickets = () => (deps.schedulesView.isLoaded() ? deps.schedulesView.tickets() : []);

  /** The first member, in order, whose project the client already knows: its History row, its live run's `projectDir`, or
   *  its ticket's. The arguments for runsGroupFor, or null. Reads loaded state only. */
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
  /** A group (a Run-after chain from schedulesView, or a user group / run sequence from /api/run-groups) as the list's group
   *  item: members carry their raw run from this tab's live map, else memberRun, else their ticket. */
  function runsGroupItem({ id, groupKind, title, members, cost = null, stop = null, grow = null, source = null, opens = null }) {
    // /api/run-groups members carry no projectKey / historyKey (src/core/run-groups.mjs member()), so a finished member's
    // href would fall back to the group page itself: the History row knows the project.
    const histPk = (pid) => (pid ? (((deps.historyCache.historyAll || []).find((p) => p && p.id === pid)) || {}).projectKey || '' : '');
    const items = members.map((m, i) => {
      const r = m.pipelineId ? latestPipelineRun(m.pipelineId) : null;
      const h = histOf(m.pipelineId);
      // An after-ticket has no start time: never pass its AFTER_RUN_AT sentinel (runModel does not read ticket.after).
      // `m.after`: the 1-based position of the member this one runs after (runChains and listRunGroups both send it),
      // so runModel reads "Waiting · starts after run 1"; a timed ticket keeps its start time instead.
      // A live member reads what its run page reads (rdModelRun: History PR, else the stored member PR; Watch PR;
      // inBase). The raw live run carries no PR, so a finished member with failing checks read "Ready to ship".
      const run = r ? memberLivePr(withChainPr(rdModelRun(r), m), m) : (m.pipelineId ? memberRun(m)
        : { ticket: { status: m.ticket ? m.ticket.status : 'scheduled', runAt: m.ticket && !m.ticket.after ? m.ticket.runAt : null,
          // A chain root that only waits for another run names that run ("starts after <title>").
          after: m.after ? { index: m.after } : m.waitsFor && m.waitsFor.title ? { title: m.waitsFor.title } : null,
          held: !!(m.ticket && m.ticket.held),
          // A run sequence's waiting member is started, canceled and changed only from its sequence.
          ...(groupKind === 'sequence' ? { sequence: true } : {}) } });
      const pk = m.historyKey || m.projectKey || histPk(m.pipelineId);
      const href = r ? `#running/${r.runId}` : m.pipelineId && pk ? `#history/${pk}/${m.pipelineId}`
        // A run sequence's waiting member opens the sequence's page, where its tickets are handled.
        : groupKind === 'sequence' ? `#group/${encodeURIComponent(id)}` : m.ticketId ? scheduleHref({ ticketId: m.ticketId }) : '#runs';
      return { position: m.position || i + 1, title: m.title, adhoc: !!m.adhoc, href, pipelineId: m.pipelineId || (r && r.pipelineId) || null,
        ...(m.plans ? { plans: true } : {}),       // a growing sequence's planning run, counted by no reader
        ...(m.skipped ? { skipped: true } : {}),   // a skipped run of a sequence is settled (groupModel)
        ...(m.canPr != null ? { canPr: m.canPr } : {}),   // a sequence's run that kept a branch the PR can come from
        projectKey: m.projectKey || pk || null,   // one ship flow: the chain dialog's GET /api/pr/remotes
        stacks: m.stacks,                         // one ship flow: a chain run started from the previous run's branch
        ticketId: m.ticketId || null, runId: r ? r.runId : '', kind: r ? 'live' : m.pipelineId ? 'hist' : 'sched', run,
        resumesAt: m.pipelineId ? resumeTicketOf(loadedTickets(), m.pipelineId)?.runAt || null : null,   // a planned resume, else it waits for a person
        roundOf: m.pipelineId ? runsRoundOf(r, h) : null,   // null for an origin: a member's own rounds fold under it
        memo: memoFor(m.pipelineId || m.ticketId || `${id}:${i}`),
        startedAt: (r && r.startedAt) || (h && h.startedAt) || null,       // the group's dispatch time
        endedAt: (h && h.mtime) || null,                                   // the time its own row says; read once the group is settled
        // The member's own cost (a chain's total sums these): max(live, History, the group's stored byPipeline):
        // a finished run in the live map at 0 never wins.
        cost: memberCostUsd(r && r.totalCostUsd, h && h.totalCostUsd, cost && cost.byPipeline ? cost.byPipeline[m.pipelineId] : undefined) };
    });
    const first = members[0] || {};
    let g = runsGroupFor({ pipelineId: first.pipelineId || '', projectDir: first.projectDir || ((first.pipelineId && latestPipelineRun(first.pipelineId)) || {}).projectDir || '', workspaceId: first.workspaceId || '', projectKey: first.projectKey || '' });
    // The first member names nothing (a ticket not started, a run this tab never saw): the earliest known run or ticket does.
    if (g.key === '') { const a = groupProjectAnchor({ members }); if (a) g = runsGroupFor(a); }
    // groupProgress keeps the fill monotonic through `memo` (max of every fraction seen). Adding a member lowers the true
    // fraction ((1+f)/2 → (1+f+f')/3), so a memo keyed by the group id alone would pin the old width and the bar would
    // not change. The memo is keyed by the member list: monotonic while the membership holds, fresh after a change.
    const sig = items.map((x) => x.pipelineId || x.ticketId || '').join(',');
    // The server's group cost (a run group) or the members' row costs (a chain), live costs on top, held by a memo.
    const liveCost = Object.fromEntries(items.filter((x) => x.kind === 'live' && x.run && typeof x.run.totalCostUsd === 'number')
      .map((x) => [x.pipelineId, x.run.totalCostUsd]));
    return { id, groupKind, title, members: items, groupKey: g.key, groupName: g.name, memo: memoFor(`group:${id}:${sig}`),
      cost, liveCost, costMemo: memoFor(`cost:${id}:${sig}`),
      ...(stop ? { stop } : {}),     // a stopped run sequence's stop, as the server sends it
      ...(grow ? { grow } : {}),     // a growing run sequence's growth (its stop's sentence, its count)
      // A stack's start branch (a run sequence's sourceBranch, an unforked chain's `source`): the last run's PR merged
      // into it means every run is merged (run-model.mjs groupModel `landed`).
      ...(source ? { source } : {}),
      // A run sequence's own pull request ({ mode, opensItself }): groupModel reads it as Opening, not Ready to ship.
      ...(opens ? { opens } : {}) };
  }
  function runsGroupItems() {
    const owned = new Set((state.runGroups || []).flatMap((g) => g.members.flatMap((m) => [m.pipelineId && `p:${m.pipelineId}`, m.ticketId && `t:${m.ticketId}`])).filter(Boolean));
    const own = (state.runGroups || []).map((g) => runsGroupItem({ id: g.id, groupKind: g.kind, title: g.title, members: g.members, cost: g.cost || null,
      stop: g.stop || null, grow: g.grow || null, source: g.kind === 'sequence' ? g.sourceBranch || null : null,
      opens: g.kind === 'sequence' && g.pr ? { mode: g.pr.mode, opensItself: g.pr.opensItself === true } : null }));
    // A run group stands for any chain that shares a member with it (a feature's Run-after chain).
    const chains = deps.schedulesView.chains()
      .filter((c) => !c.members.some((m) => owned.has(`p:${m.pipelineId}`) || owned.has(`t:${m.ticketId}`)))
      .map((c) => runsGroupItem({ id: c.id, groupKind: 'chain', title: c.title, members: c.members, source: c.source || null }));   // never c.feature
    return [...own, ...chains];
  }
  const histRun = (p, st = null) => ({ status: String((p && p.status) || (st && st.status) || '').toLowerCase(),
    pauseReason: (p && p.pauseReason) || '', pr: runPrFor(p, storedPrOf(p && p.id)), ...(p && p.inBase ? { inBase: p.inBase } : {}),
    ...(p && p.prUnknown ? { prUnknown: true } : {}),
    ...(p && p.reviewStop && typeof p.reviewStop.reason === 'string' ? { reviewStop: { reason: p.reviewStop.reason } } : {}),
    ...((p && p.nothingChanged === true) || (st && st.nothingChanged === true) ? { nothingChanged: true } : {}),
    ...(memberPrsOf(p).length ? { memberPrs: memberPrsOf(p) } : {}), ...mergeBackFactsOf(p),
    // Passed through for the model; the saved state's branch carries a round marker on a frozen row.
    // A round's History row carries its marker as `roundOf` (run-model roundOf reads `.round`).
    round: (p && (p.round || p.roundOf)) || null, branch: (st && st.branch) || null, watch: (p && p.watch) || null,
    // An interrupted run that can never resume (no resume point, its project gone): the model offers Archive instead.
    ...((p && p.resumable === false) || (st && st.resumable === false) ? { resumable: false } : {}),
    // Projects, any way: a Folder run's changes and a run without a project word the finished line; no git here, no git chrome.
    ...(modelWorkMode(p, st) !== 'git' ? { workMode: modelWorkMode(p, st) } : {}),
    ...((p && p.changes) || (st && st.changes) ? { changes: (p && p.changes) || st.changes } : {}),
    ...(gitOn() ? {} : { gitChrome: false }),
    // The loaded saved state's ledger, as the chat card's REST snapshot carries it: the line names the stage there too
    // ("Plan · failed"). A bare History row has none.
    ...(st && st.stepper ? { stepper: st.stepper, steps: st.steps || [], active: [], endReached: !!st.endReached,
      tokens: st.tokens || {}, progressFacts: st.progressFacts || null, wireDeliveries: st.wireDeliveries || {} } : {}) });
  let histItemBuilds = 0;   // every History row mapped so far: a test reads what a frame costs a long History
  function runsHistItem(p) {
    histItemBuilds++;
    const folder = isFolderRun(p); const fc = folder ? changesCounts(p.changes) : null;
    return {
      id: p.id, projectKey: p.projectKey, title: p.title, status: p.status, pauseReason: p.pauseReason,
      limitEngine: p.limitEngine || null, limitNote: limitRowNote(p),
      startedAt: p.startedAt, mtime: p.mtime, groupName: histGroupName(p), groupKind: isNoProjectRun(p) ? 'none' : projectKindForKey(p.projectKey), by: runsPersonKey(p.startedBy),
      pr: glancePrInput(p),
      archived: !!p.archived,
      roundOf: p.roundOf || null,   // a round folds into its origin (runs-list buildRunsModel)
      mock: p.mock === true,
      ...(p.resumable === false ? { resumable: false } : {}),   // histRow / rowTarget: the bar's Archive / Delete take it
      checks: typeof p.checks === 'number' ? p.checks : null,
      changes: folder ? { state: (p.changes && p.changes.state) || 'pending' } : null,
      files: folder ? (fc ? fc.total : null) : (typeof p.files === 'number' ? p.files : null),
      // A merged or closed PR is final (the server leaves it out of the summary; a live PR state newer than the stored one too).
      base: gitOn() && (hasWsMembers(p) || !deps.BASE_PR_FINAL.has(prStateOf(p.pr))) ? baseRowNote(p.baseCheck) : '',
      tags: p.tags || [],
      labels: flagOn('runLabels') ? (p.labels || []) : [],
      run: histRun(p),
      cost: runCostKnown(p.runEngine, p.runEngines) !== 'none' ? (p.totalCostUsd ?? null) : null,
    };
  }
  // The items of a list of History rows. A run's frames come many a second and most change no row, so the items are kept until
  // the list is another array (history-cache.mjs historyRowsEdited) or a fact they read beside the rows changes.
  const keptItems = new WeakMap();   // the rows' array -> { facts, limited, items }
  function runsHistItems(rows) {
    const facts = [state.projects, state.runGroups, state.ghAvailable, state.adoAvailable, deps.viewer.shared, gitOn(), flagOn('runLabels')];
    const kept = keptItems.get(rows);
    if (kept && kept.facts.every((f, i) => f === facts[i]) && kept.limited.every(([p, note]) => limitRowNote(p) === note)) return kept.items;
    const items = rows.filter(Boolean).map(runsHistItem);
    // A usage limit's note reads the resume ticket too, which can change by itself.
    const limited = rows.filter((p) => p && p.pauseReason === 'usage_limit').map((p) => [p, limitRowNote(p)]);
    keptItems.set(rows, { facts, limited, items });
    return items;
  }
  /** An after-ticket's predecessor inside a /api/run-groups group, worded "Complete Design Language Rollout · run 3". */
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

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    /** The Chats column's runs under a chat (chats-list.mjs withRuns): each { runId, pipelineId } this tab knows, as its
     *  Runs list row — the live run (the pipeline's newest lineage), else its History row. A run it does not know is null. */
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
