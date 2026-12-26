import { paintStatusDot } from './status-dot.mjs';
import { paintProgressBar, paintChainBar } from './run-progress-bar.mjs';
import { ACTION_LABEL } from '../../src/shared/run-model.mjs';
import { icon } from './icons.mjs';
import { h as textEl } from './dom.mjs';

const BAR_STATES = new Set(['starting', 'working', 'needs-you', 'paused']);
const GROUP_ENDED = new Set(['ready', 'in-review', 'merged']);
const BETWEEN_RUNS = new Set(['waiting', 'starting']);
const blankProgress = (p) => !!p && p.mode === 'nodes' && !p.step && !(p.fraction > 0);
const PRIMARY = new Set(['answer', 'resume', 'retry', 'start-now', 'ship']);
const ACTION_ICON = Object.freeze({ ship: 'pr-create', 'open-pr': 'pull-request' });
const UNAVAILABLE = Object.freeze({ retry: 'Start a new run to try again' });
const isGroup = (m) => !!(m && m.count && Array.isArray(m.members));
export function groupBarShows(m) {
  return isGroup(m) && !GROUP_ENDED.has(m.state) && !!m.progress && m.progress.total >= 2;
}

const SEP = ' · ';
export function statusText(m, { stageBar = false } = {}) {
  const own = m && (stageBar && m.barLine != null ? m.barLine : m.line);
  const line = String(own || '');
  const word = String((m && m.word) || '');
  const said = !word || !!(m && m.lineSaysState) || line.toLowerCase().includes(word.toLowerCase());
  const text = said ? line || word : line ? `${word}${SEP}${line}` : word;
  const segs = line ? line.split(SEP) : [];
  const lw = word.toLowerCase();
  let head; let rest;
  if (segs.length && (!word || (m && m.lineSaysState) || segs[0].toLowerCase().startsWith(lw))) {
    [head, ...rest] = segs;
  } else {
    head = word;
    rest = segs.filter((x) => x.toLowerCase() !== lw);
  }
  return { word, line, text, head, detail: rest.join(SEP) };
}

const barShows = (cur) => !!(cur && cur.progress && BAR_STATES.has(cur.state) && !cur.prNeeds);
export const stageBarOf = (m) => !!m && !isGroup(m) && barShows(m);

export function statusSplit(m, { stageBar = false } = {}) {
  const st = statusText(m, { stageBar });
  const segs = st.detail ? st.detail.split(SEP) : [];
  const stage = m && m.progress && m.progress.mode === 'stages' ? String(m.progress.label || '') : '';
  const working = !!m && m.state === 'working';
  const step = working ? String(m.barLine || stage || segs[0] || '') : stage && segs[0] === stage ? stage : '';
  const drop = new Set(working ? [step, stage] : [step]);
  return { head: st.head, step, rest: segs.filter((s) => s && !drop.has(s)).join(SEP) };
}

function namedStep(sp, rests, S, where) {
  const swap = (p) => (p === S ? where : p);
  const stoppedAt = `Stopped at ${S}`;
  const head = sp.head === stoppedAt ? (where ? `Stopped at ${where}` : 'Stopped') : swap(sp.head);
  const step = swap(sp.step);
  return { head, step, rests: rests.map(swap).filter((p) => p && p !== step) };
}

export function stateLineParts(host) {
  if (!host) return null;
  if (!host.__sl) {
    const doc = host.ownerDocument;
    const dot = doc.createElement('span');
    const word = textEl(doc, 'span', 'run-state-word', '');
    const step = textEl(doc, 'span', 'run-state-step', '');
    const facts = textEl(doc, 'span', 'run-state-facts', '');
    facts.hidden = true;
    const chips = textEl(doc, 'span', 'run-state-chips', '');
    host.replaceChildren(dot, word, step, facts, chips);
    host.__sl = { dot, word, step, facts, chips };
  }
  return host.__sl;
}

export function paintStateLine(host, m, { stageBar = false, rest = false, where, facts = [] } = {}) {
  if (!host || !m) return;
  const { dot, word, step, facts: factsEl } = stateLineParts(host);
  const sp = statusSplit(m, { stageBar });
  paintStatusDot(dot, m);
  const S = m.progress && m.progress.mode === 'stages' ? String(m.progress.label || '') : '';
  const rests = rest && sp.rest ? sp.rest.split(SEP) : [];
  const parts = typeof where === 'string' && S && !m.stageHead ? namedStep(sp, rests, S, where) : { head: sp.head, step: sp.step, rests };
  const after = [parts.step, ...parts.rests].filter(Boolean).join(SEP);
  const said = after ? `${SEP}${after}` : '';
  if (word.textContent !== parts.head) word.textContent = parts.head;
  if (step.textContent !== said) step.textContent = said;
  step.hidden = !said;
  const kept = (Array.isArray(facts) ? facts : []).filter((f) => typeof f === 'string' && f);
  const told = kept.length ? `${SEP}${kept.join(SEP)}` : '';
  if (factsEl.textContent !== told) factsEl.textContent = told;
  factsEl.hidden = !told;
  host.dataset.state = m.state;
  host.dataset.text = parts.head + said;
  host.title = parts.head + said + told;
}

export function kindLabel(row) {
  if (!row || row.kind !== 'chain' || !row.model) return 'Run';
  const n = row.model.count.total;
  const kind = row.groupKind === 'user' ? 'Group' : row.groupKind === 'sequence' ? 'Run sequence' : 'Chain';
  if (row.model.count.text === 'Planning') return `${kind} · Planning`;
  return `${kind} · ${n} run${n === 1 ? '' : 's'}`;
}

export function paintRunStatus(host, m, { hold = false, lead = true, rest = true, detailHref } = {}) {
  if (!host || !m) return;
  const doc = host.ownerDocument;
  if (!host.__rs) {
    host.classList.add('run-status');
    const head = textEl(doc, 'div', 'run-status-head', '');
    const dot = doc.createElement('span');
    const word = textEl(doc, 'span', 'run-status-word', '');
    const detail = textEl(doc, 'span', 'run-status-detail', '');
    detail.hidden = true;
    head.append(dot, word, detail);
    const group = textEl(doc, 'div', 'run-prog-chain run-status-group', '');
    const bar = textEl(doc, 'div', 'run-prog run-status-bar', '');
    group.hidden = true;
    bar.hidden = true;
    const roles = textEl(doc, 'div', 'run-status-roles', '');
    roles.hidden = true;
    host.append(head, roles, group, bar);
    host.__rs = { head, dot, word, detail, group, bar, roles };
  }
  const { head, dot, word, detail, group, bar } = host.__rs;
  host.dataset.state = m.state;
  host.dataset.word = m.word;
  host.dataset.line = m.line;
  if (m.prUnknown) host.dataset.prUnknown = 'true'; else delete host.dataset.prUnknown;
  const g = isGroup(m);
  const cur = g ? m.current : m;
  const show = barShows(cur);
  paintStatusDot(dot, m);
  const st = statusText(m, { stageBar: !g && show });
  host.dataset.text = st.text;
  if (word.textContent !== st.head) word.textContent = st.head;
  const said = lead ? st.detail : rest ? statusSplit(m, { stageBar: !g && show }).rest : '';
  if (typeof detailHref === 'string') {
    let link = host.__rs.link;
    if (!link || link.parentElement !== detail) {
      link = host.__rs.link = textEl(doc, 'a', 'run-status-link', '');
      detail.replaceChildren(link);
    }
    if (link.getAttribute('href') !== detailHref) link.setAttribute('href', detailHref);
    if (link.textContent !== (st.line || st.text)) link.textContent = st.line || st.text;
    detail.removeAttribute('title');
    detail.hidden = false;
    word.hidden = true;
  } else {
    if (host.__rs.link) { host.__rs.link = null; detail.hidden = true; }
    detail.textContent = said;
    detail.title = said;
    detail.hidden = !said;
    word.hidden = !lead;
  }
  dot.hidden = !lead;
  head.hidden = !lead && !said;
  if (groupBarShows(m)) {
    paintChainBar(group, { total: m.progress.total, fraction: m.progress.fraction, text: `${m.count.done} done` });
  } else group.hidden = true;
  const roles = cur ? cur.roles : null;
  host.__rs.roles.hidden = !roles;
  if (roles) {
    host.__rs.roles.replaceChildren(...(roles.refine ? [textEl(doc, 'div', 'run-role-refine', roles.refine)]
      : roles.rows.map((x) => {
        const row = textEl(doc, 'div', 'run-role-row', '');
        const rdot = doc.createElement('span');
        rdot.className = `status-dot run-role-dot${x.live ? ' is-live' : ''}`;
        row.append(rdot, textEl(doc, 'span', 'run-role-name', x.label), textEl(doc, 'span', 'run-role-state', x.state));
        row.dataset.role = x.key;
        return row;
      })));
  }
  const keep = hold && g && !!cur && !cur.prNeeds && !bar.hidden && !!bar.dataset.mode
    && (show ? blankProgress(cur.progress) : BETWEEN_RUNS.has(cur.state));
  if (keep) {
    bar.dataset.pulse = 'off';
    return;
  }
  bar.hidden = !show;
  if (show) paintProgressBar(bar, cur.progress, { pulse: !!cur.pulse });
}

export function syncActions(host, m, { own = {}, pool = [], covered = {}, disable = {}, labels = {}, skip = [], plain = [], small = true, onAction = () => {} } = {}) {
  if (!host) return;
  const doc = host.ownerDocument;
  const want = ((m && m.actions) || []).filter((id) => !skip.includes(id));
  host.__onAction = onAction;
  const made = host.__made || (host.__made = new Map());
  for (const b of new Set([...pool, ...Object.values(own)].filter(Boolean))) {
    const hit = want.find((id) => own[id] === b);
    b.hidden = !hit;
    if (hit) b.dataset.modelAction = hit; else delete b.dataset.modelAction;
  }
  for (const [id, e] of Object.entries(covered)) if (e) { if (want.includes(id)) e.dataset.modelAction = id; else delete e.dataset.modelAction; }
  const drawn = (id) => !!own[id] || !!covered[id];
  const inHost = (id) => !!own[id] && own[id].parentNode === host;
  const primary = want.find((id) => PRIMARY.has(id) && !plain.includes(id) && (!drawn(id) || inHost(id))) || null;
  for (const b of new Set(Object.values(own).filter((o) => o && o.parentNode === host))) {
    b.classList.toggle('btn-primary', !!primary && own[primary] === b);
  }
  const order = [];
  for (const id of want) {
    const o = own[id];
    if (o) { if (o.parentNode === host && !order.includes(o)) order.push(o); continue; }
    if (covered[id]) continue;
    let b = made.get(id);
    if (!b) {
      b = doc.createElement('button');
      b.type = 'button';
      b.dataset.modelAction = id;
      b.addEventListener('click', () => { if (!b.disabled) host.__onAction(b.dataset.modelAction, b); });
      made.set(id, b);
    }
    const label = labels[id] || ACTION_LABEL[id] || id;
    if (b.textContent !== label) b.replaceChildren(...(ACTION_ICON[id] ? [icon(doc, ACTION_ICON[id], 14)] : []), label);
    const why = UNAVAILABLE[id] || disable[id] || '';
    b.disabled = !!why;
    b.title = why;
    b.className = `btn${small ? ' btn-sm' : ''}${id === primary ? ' btn-primary' : ''}`;
    order.push(b);
  }
  for (const [id, b] of made) if (!want.includes(id) || drawn(id)) { b.remove(); made.delete(id); }
  // Why: Appending a button already in place drops its focus, and this runs on every repaint of a live run.
  const now = [...host.children].filter((c) => order.includes(c));
  if (now.length !== order.length || now.some((b, i) => b !== order[i])) host.append(...order);
}

export function pauseResumeOwn(btn, status) {
  if (!btn) return {};
  if (btn.dataset.action === 'resume') return { resume: btn };
  if (btn.dataset.action === 'pause' && status === 'running') return { pause: btn };
  return {};
}
