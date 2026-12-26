import { runQuestionHeading, runStepLabel } from './run-question.mjs';
import { runHeadlineMs } from './run-elapsed.mjs';
import { growStopText, sequenceStopHead } from './run-sequence-words.mjs';
import { KEYED_KINDS } from './graph/constants.mjs';
import { RUN_RECORD_KINDS, readsLikeDocument } from './artifact-kinds.mjs';
import { pauseWord } from './pause-words.mjs';
import { ENDED_SET } from './run-status.mjs';
import { CREATE_PR_LABEL, VIEW_PR_LABEL } from './ship-words.mjs';
import { clockAt, ledgerRows } from './run-steps.mjs';
import { isObj } from './is.mjs';
import { clip, plural } from './text.mjs';

const WORK_KINDS = new Set(KEYED_KINDS);
const TICKING = new Set(['starting', 'running', 'pausing']);
const ACTIVITY_WORDS_MAX = 60;
const ERROR_TITLE_MAX = 80;
const QUESTION_TEXT_MAX = 200;
const TOOL_LINE_MAX = 120;
const AGENT_ROWS = 2;
const STRIP_MAX = 12;
const PLAN_STOPS_MAX = 20;
const SLOT_WAIT = 'Waiting for a free run slot';

const str = (v) => (typeof v === 'string' ? v : '');
const webUrl = (v) => (typeof v === 'string' && /^https?:\/\//i.test(v) ? v : '');
const countOf = (v) => {
  const x = Number(v);
  return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0;
};
const msOf = (v) => {
  const x = Number(v);
  return Number.isFinite(x) && x > 0 ? x : 0;
};
const anchorOf = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
};
const OPEN = Object.freeze({ id: 'open', label: 'Open' });
const open = () => ({ ...OPEN });

const VERBS = Object.freeze({
  Read: 'Reading', Edit: 'Editing', Write: 'Editing', MultiEdit: 'Editing', NotebookEdit: 'Editing', Grep: 'Searching',
  Glob: 'Searching',
});

function bashWords(desc) {
  const d = desc.replace(/^runs?\s+/i, '');
  return /^[A-Z][a-z]/.test(d) ? d[0].toLowerCase() + d.slice(1) : d;
}

const HELPER_MARK = ' \u25b8 ';

export function helperLabelOf(source) {
  const s = str(source);
  const at = s.indexOf(HELPER_MARK);
  return at < 0 ? '' : s.slice(at + HELPER_MARK.length).trim();
}

export function activityWords(text, desc = '') {
  const t = str(text).replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const cut = t.indexOf(' ');
  const tool = cut < 0 ? t : t.slice(0, cut);
  const rest = cut < 0 ? '' : t.slice(cut + 1);
  const d = str(desc).replace(/\s+/g, ' ').trim();
  let out = t;
  if (tool === 'WebFetch' || tool === 'WebSearch') out = 'Reading the web';
  else if (Object.hasOwn(VERBS, tool) && rest) out = `${VERBS[tool]} ${rest}`;
  else if ((tool === 'Task' || tool === 'Agent') && rest) out = `Starting a helper: ${rest}`;
  else if (tool === 'Bash' && (d || rest)) out = `Running ${d ? bashWords(d) : rest}`;
  return clip(out, ACTIVITY_WORDS_MAX);
}

export function askWordsOf(pq, stepper) {
  if (!isObj(pq)) return { heading: '', text: '', count: 0 };
  const heading = runQuestionHeading(pq, runStepLabel(stepper, pq.nodeId, pq.agent));
  const qs = Array.isArray(pq.questions) ? pq.questions : null;
  const count = qs ? qs.length : Array.isArray(pq.issues) ? pq.issues.length : 1;
  const plain = pq.kind !== 'form' && pq.kind !== 'workflow';
  const first = plain && qs && isObj(qs[0]) ? str(qs[0].question).trim() : '';
  return { heading, text: clip(first, QUESTION_TEXT_MAX), count };
}

export function stopperOf(by) {
  return by === 'worca' || by === 'automation' || (typeof by === 'string' && by.startsWith('worca ')) ? 'worca' : 'person';
}

function sourceOf(run) {
  return (isObj(run.branch) && str(run.branch.source)) || str(run.sourceBranch);
}

export function lineEndFor({ run, model } = {}) {
  const r = isObj(run) ? run : {};
  if (!ENDED_SET.has(str(r.status))) return null;
  const m = isObj(model) ? model : {};
  const pr = isObj(m.pr) ? m.pr : null;
  const key = pr && pr.id === 'merged' ? 'merged' : pr && pr.id === 'conflicts' ? 'conflicts'
    : pr && pr.id !== 'closed' ? 'in-review'
      : m.state === 'failed' ? 'failed' : m.state === 'stopped' ? 'stopped' : 'done';
  const base = sourceOf(r);
  return {
    key, line: str(m.line), base, prBase: base,
    pr: pr && webUrl(pr.url) ? { ref: pr.number != null ? `PR #${pr.number}` : 'Pull request', href: pr.url } : null,
    pushed: '',
  };
}

function resetText(iso, now, clock) {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return '';
  const at = clock ? clock(iso) : clockAt(t, { now: Number.isFinite(now) ? now : t });
  return !Number.isFinite(now) || t > now ? `It resets at ${at}` : `It reset at ${at}`;
}

function changesOf(results, ended) {
  if (!ended || !isObj(results)) return null;
  const files = countOf(results.filesChanged);
  return files > 0 ? { files, added: countOf(results.additions), removed: countOf(results.deletions) } : null;
}

function checksOf(pr) {
  const c = isObj(pr) && isObj(pr.checks) ? pr.checks : null;
  if (!c) return null;
  const total = countOf(c.total);
  const failed = countOf(c.failed) + countOf(c.inherited);
  const pending = countOf(c.pending);
  const passed = Math.max(0, total - failed - pending);
  const size = passed + failed + pending;
  const cells = size > STRIP_MAX ? null : [
    ...Array(passed).fill('done'), ...Array(failed).fill('failed'),
    ...Array.from({ length: pending }, (_, i) => (i === 0 ? 'work' : 'wait')),
  ];
  return { passed, total, cells };
}

function nodesOf(stepper) {
  const map = new Map();
  const nodes = isObj(stepper) && isObj(stepper.graph) && Array.isArray(stepper.graph.nodes) ? stepper.graph.nodes : [];
  for (const n of nodes) if (isObj(n) && n.id && !map.has(n.id)) map.set(n.id, n);
  return map;
}

function workingRows(run, nodes) {
  return ledgerRows(run).filter((x) => {
    if (x.status !== 'start') return false;
    const n = nodes.get(x.nodeId);
    return (!n || WORK_KINDS.has(n.kind || 'agent')) && !/^role-/.test(String(x.taskId || ''));
  });
}

function workersOf(r, l, activity, pq) {
  const nodes = nodesOf(r.stepper);
  const rows = TICKING.has(str(r.status)) ? workingRows(r, nodes).reverse() : [];
  let marked = new Set();
  if (pq) {
    let hit = rows.filter((x) => pq.executionId && x.executionId === pq.executionId);
    if (!hit.length && pq.nodeId != null) hit = rows.filter((x) => x.nodeId === pq.nodeId);
    if (!hit.length && pq.nodeId == null) hit = rows;
    marked = new Set(hit);
  }
  const lineSteps = l && Array.isArray(l.steps) ? l.steps : [];
  const stepOf = (id) => lineSteps.find((s) => isObj(s) && s.id === id) || null;
  const acts = isObj(activity) ? activity : {};
  return rows.map((x) => {
    const step = stepOf(x.nodeId);
    const node = nodes.get(x.nodeId) || null;
    const a = Object.hasOwn(acts, x.executionId) && isObj(acts[x.executionId]) ? acts[x.executionId] : null;
    return {
      x, step, node,
      label: step && step.label ? step.label : String((node && (node.label || node.key)) || x.nodeId || ''),
      item: x.kind === 'task' && x.title ? String(x.title) : '',
      words: (a && activityWords(a.text, a.desc)) || 'Working',
      idle: marked.has(x),
    };
  });
}

function resultOf(m, { canCreatePr }) {
  const pr = isObj(m.pr) ? m.pr : null;
  const viewPr = () => (webUrl(pr.url) ? { id: 'view-pr', label: VIEW_PR_LABEL, href: pr.url } : open());
  if (pr && pr.id === 'conflicts') return { act: { id: 'fix-conflicts', label: 'Fix conflicts' } };
  if (pr && pr.id !== 'closed') return { act: viewPr() };
  const ships = !Array.isArray(m.actions) || m.actions.length > 0;
  if (m.state === 'ready' && canCreatePr && ships) return { act: { id: 'create-pr', label: CREATE_PR_LABEL } };
  return { act: open() };
}

export const START_KINDS = Object.freeze(new Set(['prompt', 'workspace-description']));
const startedWith = (f) => START_KINDS.has(str(f.kind)) || /^extras[\\/]/.test(str(f.relPath || f.path));
const ownRecord = (f) => RUN_RECORD_KINDS.has(str(f.kind)) && (f.nodeId === null || f.nodeId === undefined || f.nodeId === '');
const pathOf = (f) => str(f.relPath || f.path);

export function fileOf(files, { taken = false } = {}) {
  const kept = (Array.isArray(files) ? files : []).filter((f) => isObj(f) && pathOf(f) && !startedWith(f) && !ownRecord(f));
  const newest = new Map();
  kept.forEach((f, i) => newest.set(pathOf(f), i));
  const list = kept.filter((f, i) => newest.get(pathOf(f)) === i);
  if (taken === true || !list.length) return null;
  let pick = list[list.length - 1];
  for (let i = list.length - 1; i >= 0; i -= 1) if (readsLikeDocument(pathOf(list[i]))) { pick = list[i]; break; }
  const path = pathOf(pick);
  return { path, name: path.split(/[\\/]/).pop(), more: list.length - 1, list };
}

export function runCardOf({ run, model, line = null, activity = {}, files = null, fileTaken = false, canCreatePr = false, now,
  results = null, at = null } = {}) {
  const r = isObj(run) ? run : {};
  const m = isObj(model) ? model : {};
  const l = isObj(line) ? line : null;
  const status = str(r.status);
  const ended = ENDED_SET.has(status);
  const state = str(m.state);
  const parked = state === 'paused';
  const pr = isObj(m.pr) ? m.pr : null;
  const headline = l && isObj(l.headline) ? l.headline : null;

  const clock = !status ? null : ended ? { ms: runHeadlineMs(r) ?? 0, since: null }
    : { ms: msOf(r.elapsedMs), since: parked ? null : anchorOf(r.elapsedSince) };

  const pq = isObj(r.pendingQuestion) && !ended ? r.pendingQuestion : null;
  const setup = str(r.setupStage);
  let wait = null;
  let strip = null;
  if (pq) {
    const w = askWordsOf(pq, r.stepper);
    wait = { kind: 'ask', title: w.heading, text: w.text, act: { id: 'answer', label: 'Answer' } };
  } else if (!ended && setup.startsWith(SLOT_WAIT)) {
    const inner = /\(([^)]*)\)/.exec(setup.slice(SLOT_WAIT.length));
    wait = { kind: 'clock', title: 'Waiting for a free slot', text: inner ? inner[1].trim() : '', act: null };
  } else if (!ended && r.execEnvWaiting) {
    wait = { kind: 'clock', title: 'Waiting for a sandbox', text: '', act: null };
  } else if (parked && status === 'pausing') {
    wait = { kind: 'pause', title: 'Pausing', text: '', act: null };
  } else if (parked) {
    const a = isObj(r.lastAction) ? r.lastAction : null;
    const byYou = !!a && a.kind === 'pause' && !r.pauseReason && stopperOf(a.by) === 'person';
    const resumes = Array.isArray(m.actions) && m.actions.includes('resume');
    wait = { kind: 'pause', title: byYou ? 'Paused by you' : 'Paused',
      text: resumes ? resetText(r.limitResetAt, now, at) || pauseWord(r.pauseReason, 'sentence') || 'Nothing runs until you resume'
        : 'It cannot be resumed',
      act: resumes ? { id: 'resume', label: 'Resume' } : open() };
  } else if (state === 'failed') {
    const first = str(r.error).split(/\r?\n/)[0].trim();
    wait = { kind: 'failed', title: first ? clip(first, ERROR_TITLE_MAX) : 'It stopped with an error', text: '', act: open() };
  } else if (state === 'stopped' && isObj(r.reviewStop) && str(r.reviewStop.reason)) {
    wait = { kind: 'failed', title: 'Stopped by the reviewer', text: clip(str(r.reviewStop.reason), QUESTION_TEXT_MAX), tip: str(r.reviewStop.reason), act: open() };
  } else if (status === 'done' && pr && pr.id === 'running') {
    const c = checksOf(r.pr);
    wait = { kind: 'clock', title: 'Waiting for checks', text: c ? `${c.passed} of ${c.total} passed` : '', act: null };
    strip = c ? c.cells : null;
  }

  const workers = workersOf(r, l, activity, pq);
  const agents = workers.slice(0, AGENT_ROWS).map((w) => ({
    key: String(w.x.executionId),
    name: w.item || w.label,
    doing: w.idle ? 'Holds until you answer' : w.words,
    time: { ms: msOf(w.x.activeMs), since: w.idle ? null : anchorOf(w.x.runningSince) },
    fam: w.step ? str(w.step.fam) : str(w.node && w.node.color) || (w.node && w.node.kind === 'script' ? 'amber' : 'blue'),
    icon: w.step ? str(w.step.icon) : '',
    idle: w.idle,
  }));
  if (!workers.length && state === 'starting') {
    agents.push({ key: 'worca', name: 'Worca', doing: setup || 'Getting the run ready', time: null, fam: 'slate', icon: '', idle: false });
  }
  const extra = workers.length - Math.min(workers.length, AGENT_ROWS);
  const busy = workers.length ? workers[0].step : null;
  const waiting = busy && isObj(busy.tasks) && Array.isArray(busy.tasks.cells) ? busy.tasks.cells.filter((c) => c === 'todo').length : 0;
  const more = [extra > 0 ? `+${plural(extra, 'more agent')}` : '',
    waiting > 0 ? (waiting === 1 ? '1 task waits' : `${waiting} tasks wait`) : ''].filter(Boolean).join(' · ');

  const file = fileOf(files, { taken: fileTaken === true });

  const result = !ended || state === 'failed' || (status === 'done' && pr && pr.id === 'running') ? null
    : resultOf(m, { canCreatePr });

  return {
    state,
    word: headline ? str(headline.title) : str(m.word),
    short: str(m.word),
    sub: headline ? str(headline.sub) : '',
    prRef: headline && str(headline.href) ? str(headline.sub) : '',
    clock, line: l, strip, wait, agents, agentCount: workers.length, more, file, result,
    changes: changesOf(results, ended),
  };
}

function subExecOf(rec) {
  if (str(rec.executionId)) return rec.executionId;
  return /^x:/.test(str(rec.stepKey)) ? rec.stepKey : '';
}

function helpersOf(r, executionId, act) {
  const said = act && isObj(act.subs) ? act.subs : {};
  return (Array.isArray(r.subAgents) ? r.subAgents : [])
    .filter((h) => isObj(h) && h.id && h.status === 'running' && subExecOf(h) === executionId)
    .map((h) => {
      const label = str(h.label);
      const a = label && Object.hasOwn(said, label) && isObj(said[label]) ? said[label] : null;
      return { key: String(h.id), name: str(h.subagentType) || 'Helper', item: label, line: a ? toolLine(a.text) : '' };
    });
}

function toolLine(text) {
  return clip(str(text).replace(/\s+/g, ' ').trim(), TOOL_LINE_MAX);
}

export function workingAgentsOf({ run, line = null, activity = {} } = {}) {
  const r = isObj(run) ? run : {};
  const pq = isObj(r.pendingQuestion) && !ENDED_SET.has(str(r.status)) ? r.pendingQuestion : null;
  const acts = isObj(activity) ? activity : {};
  return workersOf(r, isObj(line) ? line : null, activity, pq).map((w) => {
    const id = String(w.x.executionId);
    const a = Object.hasOwn(acts, id) && isObj(acts[id]) ? acts[id] : null;
    return { key: id, name: w.label, item: w.item, doing: w.idle ? 'Waits for your answer' : w.words,
      line: a ? toolLine(a.text) : '', idle: w.idle, subs: helpersOf(r, id, a) };
  });
}

const MEMBER_STEP = Object.freeze({
  done: 'done', working: 'running', 'needs-you': 'asking', paused: 'paused', failed: 'failed', stopped: 'stopped',
  waiting: 'todo', skipped: 'skipped', canceled: 'skipped',
});
const SEQ_TONE = Object.freeze({ canceled: 'stopped', stopped: 'failed', 'needs-you': 'asking', working: 'running', waiting: 'starting' });
const SAY_WORD = Object.freeze({ running: 'running', asking: 'waiting for you', paused: 'paused', failed: 'failed',
  stopped: 'stopped', starting: 'waiting' });
const SETTLED_STEP = new Set(['done', 'skipped']);
const SETTLED_MEMBER = new Set(['done', 'skipped', 'canceled']);

function partsOf(v) {
  const members = (Array.isArray(v.members) ? v.members : []).filter(isObj)
    .sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0));
  const grow = isObj(v.grow) ? v.grow : null;
  const first = grow ? members.find((m) => m.plans) || members[0] || null : null;
  return { members, grow, first, builds: members.filter((m) => m !== first) };
}

function stopText(label, state, ended) {
  if (state === 'running') return `${label} · running`;
  if (state === 'todo') return `${label} · ${ended ? 'not reached' : 'not started'}`;
  if (state === 'skipped') return `${label} · not run`;
  return `${label} · ${state}`;
}

function stopOf(id, label, state, ended) {
  return { id, label, kind: 'run', fam: 'slate', icon: '', col: 0, state, round: 1, waits: false, tasks: null,
    text: stopText(label, state, ended) };
}

function stopWords(v, grow) {
  const s = isObj(v.stop) ? v.stop : null;
  if (!s) return '';
  return growStopText({ stop: s, grow, members: v.members }) || sequenceStopHead({ title: str(s.title), reason: s.reason, reviewReason: s.reviewReason });
}

export function sequenceLineOf({ view, head = null } = {}) {
  const v = isObj(view) ? view : {};
  const { members, grow, first, builds } = partsOf(v);
  const hl = isObj(head) && isObj(head.line) && Array.isArray(head.line.steps) && head.line.steps.length ? head.line : null;
  const seqState = str(v.state);
  const url = isObj(v.pr) ? webUrl(v.pr.url) : '';
  const tone = seqState === 'done' ? (url ? 'review' : 'done') : Object.hasOwn(SEQ_TONE, seqState) ? SEQ_TONE[seqState] : 'starting';
  const full = tone === 'done' || tone === 'review';
  const ended = tone === 'failed' || tone === 'stopped';
  const memberStop = (m, label = str(m.title)) => stopOf(`m${m.position}`, label, MEMBER_STEP[m.state] || 'todo', ended);

  const steps = [];
  let headCount = 0;
  let cells = null;
  if (grow) {
    if (hl) {
      for (const s of hl.steps) steps.push({ ...s });
      headCount = hl.steps.length;
      const withTasks = hl.steps.find((s) => isObj(s) && isObj(s.tasks) && countOf(s.tasks.total) > 0);
      cells = withTasks ? withTasks.tasks : null;
    } else if (first) {
      steps.push(memberStop(first, 'Plan'));
      headCount = 1;
    }
    if (builds.length) for (const m of builds) steps.push(memberStop(m));
    else if (cells) {
      const titles = isObj(head) && Array.isArray(head.tasks) ? head.tasks : [];
      const n = Math.min(countOf(cells.total), PLAN_STOPS_MAX);
      for (let k = 0; k < n; k += 1) {
        const t = isObj(titles[k]) ? str(titles[k].title) : '';
        steps.push(stopOf(`p${k + 1}`, t || `Plan ${k + 1}`, 'todo', ended));
      }
    } else steps.push(stopOf('build', 'Build', 'todo', ended));
  } else for (const m of members) steps.push(memberStop(m));
  steps.forEach((s, i) => { if (i >= headCount) s.col = i; });
  const n = steps.length;

  const firstCurrent = !!first && !SETTLED_MEMBER.has(first.state) && headCount > 0;
  let cur = -1;
  if (!full) {
    if (firstCurrent) {
      const own = hl ? Number(hl.cur) : -1;
      if (Number.isInteger(own) && own >= 0 && own < headCount) cur = own;
      else {
        const k = steps.findIndex((s, i) => i < headCount && !SETTLED_STEP.has(s.state));
        cur = k >= 0 ? k : 0;
      }
    } else {
      const from = grow ? headCount : 0;
      cur = steps.findIndex((s, i) => i >= from && !SETTLED_STEP.has(s.state));
    }
  }
  const passHead = firstCurrent && !!hl;

  const built = builds.filter((m) => m.state === 'done').length;
  const nowAt = (list) => {
    const m = list.find((x) => x.state === 'working') || list.find((x) => !SETTLED_MEMBER.has(x.state));
    return m ? list.indexOf(m) + 1 : list.length;
  };
  let title = 'Waiting';
  let sub = '';
  if (seqState === 'working') {
    if (grow && (!builds.length || (first && first.state === 'working'))) {
      title = 'Planning';
      sub = cells ? `${countOf(cells.done)} of ${countOf(cells.total)} plans` : hl && isObj(hl.headline) ? str(hl.headline.sub) : '';
    } else if (grow) {
      title = 'Building';
      sub = `plan ${nowAt(builds)} of ${builds.length}`;
    } else {
      title = 'Working';
      sub = `run ${nowAt(members)} of ${members.length}`;
    }
  } else if (seqState === 'needs-you') {
    title = 'Needs you';
    const m = members.find((x) => x.state === 'needs-you' || x.state === 'paused');
    sub = m && m.state === 'paused' ? 'paused' : '1 question';
  } else if (seqState === 'stopped') {
    title = 'Stopped';
    sub = stopWords(v, grow);
  } else if (seqState === 'canceled') {
    title = 'Stopped';
    sub = 'the rest was canceled';
  } else if (seqState === 'done') {
    title = url ? 'Pull request open' : 'Done';
    sub = `${built} of ${builds.length} built`;
  }

  const S = cur >= 0 ? steps[cur] : null;
  const prev = full ? (n ? steps[n - 1].label : '') : cur > 0 ? steps[cur - 1].label : '';
  const next = !full && cur >= 0 && cur + 1 < n ? steps[cur + 1].label : '';
  return {
    key: steps.map((s) => s.id).join(','), tone, full,
    headline: { title, sub, href: '' },
    steps, cur, also: [],
    at: S ? { index: cur, of: n, label: S.label } : null,
    parked: passHead && Array.isArray(hl.parked) ? hl.parked.map((p) => ({ ...p })) : [],
    arrow: passHead && isObj(hl.arrow) ? { ...hl.arrow } : null,
    chip: passHead && isObj(hl.chip) ? { ...hl.chip } : null,
    foot: { prev, word: next ? 'Next:' : '', next },
    say: S ? `Step ${cur + 1} of ${n}: ${S.label}, ${SAY_WORD[tone] || title.toLowerCase()}` : sub ? `${title}, ${sub}` : title,
    sayKey: [S ? S.id : '', tone].join('|'),
    loops: [],
  };
}

const TASK_ROW = Object.freeze({
  pending: ['todo', ''], todo: ['todo', ''], running: ['work', 'Planning'], now: ['work', 'Planning'], start: ['work', 'Planning'],
  done: ['done', 'Done'], failed: ['failed', 'Failed'], fail: ['failed', 'Failed'], error: ['failed', 'Failed'],
});

export function planRowsOf({ tasks = null, run = null } = {}) {
  const list = (Array.isArray(tasks) ? tasks : []).filter(isObj);
  if (!list.length) return null;
  const rows = list.map((t) => {
    const [mark, end] = Object.hasOwn(TASK_ROW, t.state) ? TASK_ROW[t.state] : ['todo', ''];
    const row = { mark, text: str(t.title), end };
    return str(t.file) && str(run) ? { ...row, opens: { file: { run, path: t.file } } } : row;
  });
  const done = list.filter((t) => t.state === 'done').length;
  return { sub: `${done} of ${list.length} done`, rows };
}
