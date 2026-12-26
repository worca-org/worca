import { runProgress, groupProgress, askWhat } from './run-progress.mjs';
import { liveRoleRows } from './review/role-review.mjs';
import { parseAzurePrUrl } from './azure-remote.mjs';
import { parseBitbucketPrUrl } from './bitbucket-remote.mjs';
import { openQuestion } from './run-status.mjs';
import { clockAt } from './run-steps.mjs';
import { pauseWord } from './pause-words.mjs';
import { CREATE_PR_LABEL, VIEW_PR_LABEL, doneStatusWord } from './ship-words.mjs';
import { plural } from './text.mjs';

export const RUN_STATES = Object.freeze({
  starting: Object.freeze({ word: 'Starting', dot: 'peach', pulse: true, symbol: null }),
  working: Object.freeze({ word: 'Working', dot: 'peach', pulse: true, symbol: null }),
  'needs-you': Object.freeze({ word: 'Needs you', dot: 'amber', pulse: false, symbol: 'question' }),
  paused: Object.freeze({ word: 'Paused', dot: 'grey', pulse: false, symbol: null }),
  waiting: Object.freeze({ word: 'Waiting', dot: 'grey-ring', pulse: false, symbol: null }),
  failed: Object.freeze({ word: 'Failed', dot: 'red', pulse: false, symbol: 'alert' }),
  stopped: Object.freeze({ word: 'Stopped', dot: 'dark-grey', pulse: false, symbol: null }),
  ready: Object.freeze({ word: 'Ready', dot: 'green', pulse: false, symbol: null }),
  'in-review': Object.freeze({ word: 'In review', dot: 'green', pulse: false, symbol: null }),
  merged: Object.freeze({ word: 'Merged', dot: 'violet', pulse: false, symbol: null }),
});

export const PR_UNKNOWN_LOOK = Object.freeze({ word: 'Finished', dot: 'grey', icon: 'none' });

export const ACTION_LABEL = Object.freeze({
  stop: 'Stop', pause: 'Pause', answer: 'Answer', resume: 'Resume', 'start-now': 'Start now', cancel: 'Cancel',
  retry: 'Retry', report: 'Report', archive: 'Archive', ship: CREATE_PR_LABEL, 'open-pr': VIEW_PR_LABEL, 'ask-changes': 'Ask for changes',
});

export const MENU_ACTIONS = Object.freeze(['archive', 'report']);

export const HEAD_ACTIONS = Object.freeze(['ship', 'open-pr', 'retry', 'ask-changes']);

const ACTIONS = Object.freeze({
  starting: ['stop'], working: ['pause', 'stop'], 'needs-you': ['answer', 'stop'], paused: ['resume', 'stop'],
  waiting: ['start-now', 'cancel'], failed: ['retry', 'report'], stopped: ['archive'], ready: ['ship'],
  'in-review': ['open-pr'], merged: ['archive'],
});

const SEQUENCE_OWNS = new Set(['start-now', 'cancel']);

const PLAIN_PAUSE = new Set(['error', 'recoverable', 'model_confirm']);
const pauseCause = (reason) => (PLAIN_PAUSE.has(reason) ? '' : pauseWord(reason, 'lower'));

const PR_STATES = Object.freeze({
  draft: { word: 'Draft', tone: 'ink-2' },
  ready: { word: 'Ready', tone: 'green-ink' },
  changes: { word: 'Changes requested', tone: 'amber-ink' },
  conflicts: { word: 'Conflicts', tone: 'red-ink' },
  failing: { word: 'Checks failing', tone: 'red-ink' },
  running: { word: 'Checks running', tone: 'ink-2' },
  fixing: { word: 'Fixing', tone: 'ink-2' },
  merged: { word: 'Merged', tone: 'violet-ink' },
  closed: { word: 'Closed', tone: 'red-ink' },
});
const gitIcon = (s, pr) => (s === 'MERGED' ? 'merge' : s === 'CLOSED' ? 'pull-request-closed'
  : pr.draft || pr.isDraft ? 'pull-request-draft' : 'pull-request');

const PARKED = new Set(['paused', 'pausing', 'interrupted']);
const LIVE = new Set(['starting', 'working', 'needs-you', 'paused']);
const FINISHED = new Set(['ready', 'in-review', 'merged']);
export const isFinishedState = (state) => FINISHED.has(state);
const TICKET_STATE = Object.freeze({ scheduled: 'waiting', missed: 'waiting', firing: 'starting', fired: 'starting',
  failed: 'failed', canceled: 'stopped', skipped: 'stopped' });

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const join = (...parts) => cap(parts.filter(Boolean).join(' · '));

export function prState(pr) {
  if (!pr || (!pr.url && pr.number == null)) return null;
  const s = String(pr.state || '').toUpperCase();
  const checks = pr.checks && typeof pr.checks === 'object' ? pr.checks : null;
  const conflicts = String(pr.mergeable || '').toUpperCase() === 'CONFLICTING';
  const failing = !!checks && checks.state === 'failing';
  const id = s === 'MERGED' ? 'merged' : s === 'CLOSED' ? 'closed'
    : (conflicts || failing) && pr.fixing ? 'fixing'
    : conflicts ? 'conflicts' : failing ? 'failing'
    : String(pr.reviewDecision || '').toUpperCase() === 'CHANGES_REQUESTED' ? 'changes'
    : checks && checks.state === 'pending' ? 'running'
    : pr.fixing ? 'fixing' : pr.draft || pr.isDraft ? 'draft' : 'ready';
  const number = pr.number ?? null;
  const url = pr.url || null;
  const ref = number == null ? 'Pull request' : `PR #${number}`;
  const title = id === 'failing' ? `${checks.failed} of ${checks.total} checks failed · ${ref}`
    : id === 'running' ? `${checks.pending} of ${checks.total} checks running · ${ref}`
    : id === 'conflicts' ? `Conflicts with the base branch · ${ref}`
    : number == null ? 'Pull request' : /github\.com\//.test(url || '') ? `PR #${number} · open on GitHub` : `PR #${number}`;
  const word = id === 'closed' && parseAzurePrUrl(url) ? 'Abandoned'
    : id === 'closed' && parseBitbucketPrUrl(url) ? 'Declined' : PR_STATES[id].word;
  return { id, ...PR_STATES[id], icon: gitIcon(s, pr), word, number, url, title, needsYou: id === 'conflicts' || id === 'failing',
    ...(pr.pending ? { pending: true } : {}),
    ...(typeof pr.base === 'string' && pr.base ? { base: pr.base } : {}) };
}

const PR_URGENCY = ['conflicts', 'failing', 'changes', 'running', 'fixing', 'ready', 'draft', 'merged', 'closed'];

export function memberPrState(prs) {
  const states = (Array.isArray(prs) ? prs : []).map(prState).filter(Boolean);
  if (!states.length) return null;
  const top = PR_URGENCY.map((id) => states.find((s) => s.id === id)).find(Boolean);
  if (states.length === 1) return top;
  return { ...top, count: states.length, word: `${top.word} · ${plural(states.length, 'PR')}`, title: `${states.length} pull requests · ${top.title}` };
}

const prReasonLine = (pr) => (pr.count > 1 || pr.number == null ? pr.word : `${pr.word} · PR #${pr.number}`);

function stateOf(run, pr) {
  const s = String(run.status || '');
  if (!s && run.ticket) return TICKET_STATE[run.ticket.status] || 'waiting';
  if (openQuestion(run)) return 'needs-you';
  if (s === 'created' || s === 'starting') return 'starting';
  if (PARKED.has(s)) return 'paused';
  if (s === 'error') return 'failed';
  if (s === 'done') return pr && pr.id === 'merged' ? 'merged' : pr && pr.needsYou ? 'needs-you'
    : pr && pr.id !== 'closed' ? 'in-review' : 'ready';
  if (s === 'running') {
    const rows = (run.steps || []).filter((r) => r && r.nodeId != null);
    return !rows.length && !(run.active || []).length ? 'starting' : 'working';
  }
  return 'stopped';
}

function labelOfNode(run, nodeId) {
  const nodes = (run.stepper && run.stepper.graph && run.stepper.graph.nodes) || [];
  const n = nodes.find((x) => x && x.id === nodeId);
  return n ? String(n.label || n.key || n.id) : '';
}

function failedStep(run, where) {
  const err = [...(run.steps || [])].reverse().find((r) => r && r.status === 'error');
  const label = err ? labelOfNode(run, err.nodeId) : '';
  return label && label.toLowerCase() !== String(where).toLowerCase() ? label : '';
}

function singleLine(state, run, prog, pr, opts) {
  const where = prog && prog.mode === 'stages' ? prog.label : '';
  switch (state) {
    case 'starting': return 'Starting';
    case 'working': return join(where, prog ? prog.step || prog.what : '') || 'Working';
    case 'needs-you': return join(where, 'needs you', askWhat(run.pendingQuestion).replace(/^answer /, ''));
    case 'paused': {
      const s = String(run.status);
      if (s === 'pausing') return join(where, 'pausing');
      if (run.resumePending) return join(where, 'resuming');
      return join(where, 'paused', s === 'interrupted' ? 'interrupted' : pauseCause(run.pauseReason));
    }
    case 'waiting': {
      if (run.ticket && run.ticket.held) return 'Waiting';
      const runAt = run.ticket && run.ticket.runAt;
      const at = !runAt ? '' : opts.at ? opts.at(runAt) : clockAt(Date.parse(runAt), opts);
      const a = (run.ticket && run.ticket.after) || null;
      const after = !a ? '' : a.group && a.index ? `starts after ${a.group} · run ${a.index}`
        : a.index ? `starts after run ${a.index}` : a.title ? `starts after ${a.title}` : '';
      return join('Waiting', at ? `starts ${at}` : after);
    }
    case 'failed': return join(where, 'failed', failedStep(run, where));
    case 'stopped': return where ? `Stopped at ${where}` : 'Stopped';
    case 'ready': return doneStatusWord('ready');
    case 'in-review': return pr && pr.number != null ? `In review · PR #${pr.number}` : 'In review';
    default: return pr && pr.inBase ? pr.word : 'Merged';
  }
}

const WATCH_LIVE = new Set(['starting', 'fixing', 'publishing']);
export const WATCH_WHY = Object.freeze({
  cap: 'checks still failing', 'fix-failed': 'the last fix run failed', 'fix-interrupted': 'the last fix run was interrupted',
  'no-change': 'the last fix changed nothing', 'conflict-markers': 'conflicts remain', 'base-not-merged': 'conflicts remain',
  'push-refused': 'the push was refused', 'remote-moved': 'the branch moved',
});

export function baseNotFetchedText(reason) {
  const [code, ...rest] = String(reason || '').split(':');
  if (code !== 'base-not-fetched') return null;
  const ref = rest.join(':');
  const at = ref.indexOf('/');
  if (at < 1) return "the pull request's base commit was not fetched";
  return `the pull request's base commit is not in ${ref}: fetch ${ref.slice(at + 1)} from its repository`;
}
export function watchWhy(reason) {
  return baseNotFetchedText(reason) ?? (Object.hasOwn(WATCH_WHY, reason) ? WATCH_WHY[reason] : null);
}

function roundOf(run) {
  const x = run.round || (run.branch && typeof run.branch === 'object' ? run.branch.roundOf : null);
  const n = x ? Number(x.n ?? x.round) : NaN;
  return n >= 2 ? { n, request: String(x.request || ''), by: x.by || null } : null;
}

function watchOf(w) {
  if (!w || typeof w !== 'object') return null;
  const s = String(w.status || '');
  if (WATCH_LIVE.has(s)) return { live: true, stopped: false, line: '' };
  if (s !== 'needs-person') return null;
  const n = Number(w.fixRuns) || 0;
  return { live: false, stopped: true, line: join('Needs you', 'Watch stopped', `${plural(n, 'fix run')}, ${watchWhy(w.reason) || 'needs a person'}`) };
}
const inBaseChip = (r) => (r.inBase && r.inBase.base ? { id: 'merged', ...PR_STATES.merged, icon: 'merge', word: `Merged · in ${r.inBase.base}`,
  number: null, url: null, title: `Already in ${r.inBase.base} through another branch · no pull request of its own`, needsYou: false, inBase: true } : null);
const prOf = (r, watch) => {
  const own = watch && watch.live && r.pr && typeof r.pr === 'object' ? r.pr : null;
  const members = own && Array.isArray(r.memberPrs)
    ? r.memberPrs.map((p) => (p && p.url && p.url === own.url ? { ...p, fixing: true } : p)) : r.memberPrs;
  return memberPrState(members) || prState(own ? { ...own, fixing: true } : r.pr) || inBaseChip(r);
};

function notMergedBackOf(r, pr) {
  const mb = r.sameAsSource === true && !pr && r.mergeBack && typeof r.mergeBack === 'object' ? r.mergeBack : null;
  if (!mb) return null;
  const refused = Array.isArray(mb.members) ? mb.members.some((m) => m && m.merged === false) : mb.merged === false;
  return refused ? String(r.sourceBranch || 'its source branch') : null;
}

export function finishedNeedsYou(run) {
  const r = run || {};
  const watch = watchOf(r.watch);
  const pr = prOf(r, watch);
  if (notMergedBackOf(r, pr)) return true;
  if (roundOf(r) || r.prDeduped) return false;
  if (pr && (pr.id === 'merged' || pr.id === 'closed')) return false;
  return !!(watch && watch.stopped) || !!(pr && pr.needsYou);
}

function roundLine(state, round, base, prog, finished) {
  if (!round) return { line: base, lineSaysState: false };
  if (state === 'working') {
    const what = (round.by === 'watch' || round.by === 'resolve') && round.request ? round.request : (prog && prog.mode === 'stages' && prog.label) || 'working';
    return { line: join('Running', `Round ${round.n}`, what), lineSaysState: true };
  }
  if ((LIVE.has(state) && !finished) || state === 'failed') return { line: join(`Round ${round.n}`, base), lineSaysState: false };
  return { line: base, lineSaysState: false };
}

const RUN_MODES = new Set(['folder', 'none']);
function workModeOf(r) {
  for (const x of [r.workMode, r.branch && typeof r.branch === 'object' ? r.branch.workMode : null]) if (RUN_MODES.has(x)) return x;
  return 'git';
}
const FINISHING = Object.freeze({ word: 'Finishing', line: 'Finishing' });
export const NOTHING_CHANGED = 'Nothing changed';

function finishedWords(r, mode) {
  if (mode === 'folder') {
    const c = (Object.hasOwn(r, 'changes') ? r.changes : r.branch && typeof r.branch === 'object' ? r.branch.changes : null) || null;
    const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    const total = c && c.counts && typeof c.counts === 'object' ? n(c.counts.added) + n(c.counts.modified) + n(c.counts.deleted) : null;
    const word = total === 0 ? 'Finished' : c && c.state === 'applied' ? 'Applied' : c && c.state === 'discarded' ? 'Discarded' : 'Finished';
    return { word, line: join(word, total == null ? '' : total === 0 ? 'no files changed' : `${plural(total, 'file')} changed`) };
  }
  if (mode === 'none' || r.gitChrome === false) return { word: 'Finished', line: 'Finished' };
  const one = r.target !== 'workspace' && !(r.branches && typeof r.branches === 'object');
  const br = one && r.branch && typeof r.branch === 'object' ? r.branch : null;
  if (r.nothingChanged === true) return { word: 'Done', line: `Done · ${NOTHING_CHANGED}` };
  return br && br.branchDeleted ? { word: 'Done', line: 'Done' } : null;
}

export function runModel(run, opts = {}) {
  const r = run || {};
  const watch = watchOf(r.watch);
  const pr = prOf(r, watch);
  const round = roundOf(r);
  const quiet = !!round || !!r.prDeduped;
  const watchNeeds = !quiet && !!(watch && watch.stopped) && String(r.status || '') === 'done'
    && !(pr && (pr.id === 'merged' || pr.id === 'closed'));
  const unmerged = String(r.status || '') === 'done' ? notMergedBackOf(r, pr) : null;
  const state = watchNeeds || unmerged ? 'needs-you' : stateOf(r, quiet && pr && pr.needsYou ? { ...pr, needsYou: false } : pr);
  const mode = workModeOf(r);
  const fin = state === 'ready' ? (r.finishing === true ? FINISHING : finishedWords(r, mode)) : null;
  const prUnknown = state === 'ready' && !fin && !pr && r.prUnknown === true;
  const prog = r.status ? runProgress(r, opts.memo || null) : null;
  const meta = RUN_STATES[state];
  const prNeeds = !!unmerged || (!quiet && state === 'needs-you' && !openQuestion(r) && (watchNeeds || !!(pr && pr.needsYou)));
  const actions = fin || unmerged ? [] : watchNeeds ? ['open-pr', 'ask-changes'] : prNeeds ? ['open-pr']
    : r.status === 'interrupted' ? (r.resumable === false ? ['archive'] : ['resume', 'archive'])
    : r.ticket && r.ticket.sequence ? ACTIONS[state].filter((a) => a !== 'start-now' && a !== 'cancel')
    : r.ticket && r.ticket.held ? ACTIONS[state].filter((a) => a !== 'start-now') : ACTIONS[state];
  const base = fin ? fin.line : prUnknown ? 'PR status unknown' : state === 'starting' && mode === 'folder' ? 'Copying the folder'
    : unmerged ? `Not merged back into ${unmerged}` : watchNeeds ? watch.line : prNeeds ? prReasonLine(pr) : singleLine(state, r, prog, pr, opts);
  const { line, lineSaysState } = roundLine(state, round, base, prog, prNeeds);
  const barLine = state === 'working' && !round && prog && prog.mode === 'stages' ? cap(prog.step || prog.what || '') : null;
  return { state, ...meta, ...(fin ? { word: fin.word } : {}), symbol: prNeeds ? null : meta.symbol, line, lineSaysState, barLine, actions: [...actions], pr, prNeeds,
    round, progress: prog, roles: liveRoleRows(r, { stage: prog ? prog.stage : null }), ...(r.ticket && r.ticket.held ? { held: true } : {}),
    ...(prUnknown ? { prUnknown: true, ...PR_UNKNOWN_LOOK } : {}), ...(unmerged ? { notMergedBack: unmerged } : {}) };
}

const OPEN_PR = ['ready', 'draft', 'changes', 'conflicts', 'failing', 'running', 'fixing'];
const doneLike = (m) => FINISHED.has(m.state) || !!m.prNeeds;
const asPart = (m) => ({ state: doneLike(m) ? 'done' : m.state === 'failed' ? 'failed'
  : LIVE.has(m.state) ? 'current' : 'waiting', progress: m.progress });

const sameBranch = (source, base) => source === base || source === `origin/${base}`;

export function groupModel(group, opts = {}) {
  const g = group || {};
  const members = (g.members || []).map((m) => runModel(m, { ...opts, memo: m.memo || null }));
  const builds = members.filter((_, i) => !(g.members[i] && g.members[i].plans));
  const planning = !!(g.grow && typeof g.grow === 'object' && g.grow.state !== 'done');
  const total = builds.length;
  const done = builds.filter(doneLike).length;
  const pr = prState(g.pr);
  const live = members.filter((_, i) => !(g.members[i] && g.members[i].skipped));
  const failed = live.find((m) => m.state === 'failed');
  const halted = g.kind === 'sequence' ? members.find((_, i) => g.members[i] && g.members[i].stopHere === true && !g.members[i].skipped) : null;
  const before = failed || live.find((m) => LIVE.has(m.state)) || live.find((m) => m.state === 'waiting')
    || (live.every(doneLike) ? null : live.find((m) => m.state === 'stopped')) || null;
  const current = before || halted || null;
  const lastPr = typeof g.source === 'string' && g.source && builds.length ? builds[builds.length - 1].pr : null;
  const landing = lastPr && lastPr.id === 'merged' && lastPr.base && sameBranch(g.source, lastPr.base)
    ? { base: lastPr.base, number: lastPr.number, url: lastPr.url } : null;
  let noShip = false;
  let landed = null;
  let state;
  if (current) state = before ? current.state : 'stopped';
  else if (planning) state = g.grow.state === 'pending' ? 'working' : 'stopped';
  else if (pr) state = pr.id === 'merged' ? 'merged' : pr.id === 'closed' ? 'ready' : 'in-review';
  else if (live.length && live.every((m) => m.state === 'merged')) state = 'merged';
  else if (landing) { state = 'merged'; landed = landing; }
  else {
    const open = (m) => !!(m.pr && OPEN_PR.includes(m.pr.id));
    const rel = members.filter((_, i) => !(g.members[i] && g.members[i].skipped)
      && !(g.kind === 'sequence' && g.members[i] && g.members[i].canPr === false));
    if (!rel.length && !live.some(open)) { state = 'stopped'; noShip = true; }
    else if (!rel.length) state = 'in-review';
    else if (rel.every((m) => m.state === 'merged') && !live.some(open)) state = 'merged';
    else state = live.some(open) && rel.every((m) => open(m) || m.state === 'merged') ? 'in-review' : 'ready';
  }
  const opening = g.kind === 'sequence' && !!g.pr && g.pr.opensItself === true && !current && !planning && state === 'ready';
  if (opening) state = 'working';
  const idx = current ? builds.indexOf(current) : -1;
  const atPlanning = current ? idx < 0 : planning;
  const where = atPlanning ? 'Planning' : `Run ${idx + 1} of ${total}`;
  const tail = () => {
    if (noShip) return 'No run kept a branch to ship';
    if (opening) return g.pr.mode === 'one' ? 'Opening its pull request' : 'Opening its pull requests';
    if (!current && state === 'working') return where;
    switch (state) {
      case 'starting': return `${where} · starting`;
      case 'working': {
        const rd = current.round;
        const what = rd && (rd.by === 'watch' || rd.by === 'resolve') && rd.request ? rd.request : (current.progress && current.progress.label) || 'working';
        return rd ? `${where} · round ${rd.n} · ${what}` : `${where} · ${what}`;
      }
      case 'needs-you': return `${where} · needs you`;
      case 'paused': return `${where} · paused`;
      case 'failed': return `${where} · failed`;
      case 'waiting': return current.held ? `${where} · waiting` : idx > 0 ?`${where} · waiting for run ${idx}` : join(where, current.line.replace(/^Waiting · /, '').replace(/^Waiting$/, 'waiting'));
      case 'stopped': return atPlanning ? 'Stopped at its planning run' : `Stopped at run ${idx + 1} of ${total}`;
      case 'ready': return `${doneStatusWord('ready')} · ${done} of ${total} done`;
      case 'in-review': {
        const urls = new Set(members.filter((m) => m.pr && m.pr.id !== 'merged' && m.pr.id !== 'closed').map((m) => m.pr.url || `#${m.pr.number}`));
        return `In review · ${plural(pr ? 1 : urls.size, 'PR')}`;
      }
      default: return 'Merged';
    }
  };
  const meta = RUN_STATES[state];
  const prUnknown = state === 'ready' && members.some((m) => m.prUnknown);
  const line = prUnknown ? `PR status unknown · ${done} of ${total} done` : tail();
  const progress = groupProgress(members.map(asPart), { memo: g.memo || null });
  const prNeedsCurrent = !!(current && current.prNeeds);
  const asks = members.some((x) => x.state === 'needs-you' && !x.prNeeds);
  const symbol = state === 'needs-you' && !asks ? null : meta.symbol;
  const prList = [pr, ...members.map((m) => m.pr).filter((p) => p && p.id !== 'closed' && !p.inBase)].filter(Boolean);
  const seen = new Set();
  let prCount = 0;
  for (const p of prList) {
    if (p.count > 1) { prCount += p.count; continue; }
    const k = p.url || `#${p.number}`;
    if (!seen.has(k)) { seen.add(k); prCount += 1; }
  }
  const prUrl = prCount === 1 ? prList[0].url || null : null;
  return { kind: g.kind || 'chain', title: g.title || '', state, ...(opening ? { opening: true } : {}), ...(noShip ? { noShip: true } : {}), ...meta, symbol, line, actions: prNeedsCurrent ? [...current.actions]
      : opening ? []
      : g.kind === 'sequence' ? ACTIONS[state].filter((a) => !SEQUENCE_OWNS.has(a))
      : current && current.held ? ACTIONS[state].filter((a) => a !== 'start-now') : [...ACTIONS[state]],
    prNeeds: prNeedsCurrent && live.every(doneLike), pr, prCount, prUrl, count: { done, total, text: planning ? 'Planning' : `${done}/${total}` }, progress, current, members, builds,
    ...(prUnknown ? { prUnknown: true, ...PR_UNKNOWN_LOOK } : {}),
    ...(landed ? { landed } : {}) };
}
