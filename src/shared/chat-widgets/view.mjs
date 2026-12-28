import { CHAT_WIDGET_LIMITS, CELL_STATES } from './check.mjs';
import { plural } from '../text.mjs';

const MARKS = Object.freeze({
  starting: Object.freeze({ mark: 'work', word: 'Working' }),
  working: Object.freeze({ mark: 'work', word: 'Working' }),
  'needs-you': Object.freeze({ mark: 'ask', word: 'Needs you' }),
  waiting: Object.freeze({ mark: 'wait', word: 'Waiting' }),
  paused: Object.freeze({ mark: 'wait', word: 'Paused' }),
  stopped: Object.freeze({ mark: 'wait', word: 'Stopped' }),
  skipped: Object.freeze({ mark: 'wait', word: 'Skipped' }),
  canceled: Object.freeze({ mark: 'wait', word: 'Canceled' }),
  failed: Object.freeze({ mark: 'failed', word: 'Failed' }),
  done: Object.freeze({ mark: 'done', word: '' }),
  ready: Object.freeze({ mark: 'done', word: '' }),
  'in-review': Object.freeze({ mark: 'done', word: '' }),
  merged: Object.freeze({ mark: 'done', word: '' }),
  todo: Object.freeze({ mark: 'todo', word: '' }),
});
const GROUP_MARK = Object.freeze({ working: 'work', 'needs-you': 'ask', stopped: 'failed', done: 'done' });
const MARK_ORDER = Object.freeze(['ask', 'failed', 'work', 'wait', 'todo', 'done']);
const LIVE_MARKS = new Set(['work', 'ask', 'failed']);
const CHILD_STATES = new Set(['working', 'needs-you', 'paused']);
const ENDED_DONE = new Set(['ready', 'in-review', 'merged']);
const HELD = new Set(['waiting', 'starting', 'scheduled']);
const BIND_KINDS = Object.freeze(['run', 'steps', 'files', 'group']);

export function stateMark(state) {
  const m = typeof state === 'string' && Object.hasOwn(MARKS, state) ? MARKS[state] : null;
  return m ? { mark: m.mark, word: m.word } : { mark: null, word: '' };
}

function bindOf(row) {
  const bind = row && row.bind;
  if (!bind || typeof bind !== 'object') return null;
  const kind = BIND_KINDS.find((k) => typeof bind[k] === 'string');
  return kind ? { kind, id: bind[kind], each: kind === 'group' && bind.each === true } : null;
}
const rowsOf = (widget) => (widget && Array.isArray(widget.rows) ? widget.rows.filter(Boolean) : []);

export function bindTargets(widget) {
  const out = [];
  const seen = new Set();
  const add = (kind, id) => {
    const key = `${kind}:${id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, id });
  };
  for (const row of rowsOf(widget)) {
    const b = bindOf(row);
    if (!b) continue;
    add(b.kind, b.id);
    if (b.kind === 'steps') add('run', b.id);
  }
  return out;
}

export function aboutOf(widget) {
  const a = widget && widget.about;
  if (a && typeof a === 'object') {
    if (typeof a.run === 'string' && a.run) return { run: a.run };
    if (typeof a.group === 'string' && a.group) return { group: a.group };
  }
  const shared = new Set(bindTargets(widget).map((t) => (t.kind === 'group' ? `group:${t.id}` : `run:${t.id}`)));
  if (shared.size !== 1) return null;
  const [one] = shared;
  const at = one.indexOf(':');
  return { [one.slice(0, at)]: one.slice(at + 1) };
}

const viewRow = (mark, text, end = '', opens = null, child = false, piece = null) => ({ mark, text, end, child, opens, piece });

const count = (v) => Number.isSafeInteger(v) && v >= 0;
const isTime = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));
function pieceOf(row) {
  const { cells, ring, changes, clock } = row;
  if (Array.isArray(cells)) return cells.length && cells.every((c) => CELL_STATES.includes(c)) ? { kind: 'cells', cells: [...cells] } : null;
  if (ring && typeof ring === 'object') {
    return count(ring.done) && count(ring.total) && ring.total >= 1 && ring.done <= ring.total
      ? { kind: 'ring', done: ring.done, total: ring.total } : null;
  }
  if (changes && typeof changes === 'object') {
    return count(changes.added) && count(changes.removed)
      ? { kind: 'changes', added: changes.added, removed: changes.removed, files: count(changes.files) ? changes.files : null } : null;
  }
  if (clock && typeof clock === 'object') {
    if (isTime(clock.since)) return { kind: 'clock', since: clock.since };
    if (isTime(clock.until)) return { kind: 'clock', until: clock.until };
  }
  return null;
}

function writtenRows(row) {
  const open = row.open || null;
  const opens = open && open.artifact ? { file: { run: open.artifact.run, path: open.artifact.path } }
    : open && typeof open.attachment === 'string' ? { attachment: open.attachment } : null;
  return [{ row: viewRow(row.state ?? null, row.label, row.value ?? '', opens, false, pieceOf(row)), source: null }];
}

function boundRows(row, b, f) {
  if (f === undefined) return [{ row: viewRow(null, row.label ?? '…'), source: null }];
  if (f === null) return [{ row: viewRow(null, row.label ?? 'Removed'), source: null }];
  const run = { run: b.id };
  if (b.kind === 'run') {
    const { mark, word } = stateMark(f.state);
    const end = f.state === 'working' && f.step ? `Working · ${f.step}` : word;
    return [{ row: viewRow(mark, row.label ?? f.title, end, { run: b.id }), source: run }];
  }
  if (b.kind === 'steps') {
    const out = [];
    for (const s of Array.isArray(f) ? f : []) {
      const end = s.state === 'needs-you' ? 'Needs you' : s.state === 'failed' ? 'Failed'
        : s.count ? `${s.count.done} of ${s.count.total}` : '';
      out.push({ row: viewRow(stateMark(s.state).mark, s.name, end), source: run });
      if (Array.isArray(s.items) && CHILD_STATES.has(s.state)) {
        for (const item of s.items) {
          const m = stateMark(item.state);
          out.push({ row: viewRow(m.mark, item.title, m.word, null, true), source: run });
        }
      }
    }
    return out;
  }
  if (b.kind === 'files') {
    return (Array.isArray(f) ? f : []).map((file) => ({
      row: viewRow(null, file.name, '', { file: { run: b.id, path: file.path } }), source: run,
    }));
  }
  const group = { group: b.id };
  if (!b.each) {
    const mark = Object.hasOwn(GROUP_MARK, f.state) ? GROUP_MARK[f.state] : 'wait';
    return [{ row: viewRow(mark, row.label ?? f.title, f.planning ? 'Planning' : `${f.done} of ${f.total}`, { group: b.id }), source: group }];
  }
  return (Array.isArray(f.members) ? f.members : []).map((m) => {
    const { mark, word } = stateMark(m.state);
    return { row: viewRow(mark, m.title, word, m.run ? { run: m.run } : null), source: group };
  });
}

const HERO_SEGS_MAX = 24;
const SEG_OF = Object.freeze({ done: 'done', work: 'work', ask: 'work', failed: 'failed' });

export function rowsHero(rows) {
  const top = (Array.isArray(rows) ? rows : []).filter((r) => r && !r.child);
  if (!top.length || top.some((r) => r.piece)) return null;
  const marked = top.filter((r) => r.mark);
  if (marked.length >= 2) {
    return {
      kind: 'count',
      done: marked.filter((r) => r.mark === 'done').length,
      total: marked.length,
      segs: marked.length <= HERO_SEGS_MAX ? marked.map((r) => (Object.hasOwn(SEG_OF, r.mark) ? SEG_OF[r.mark] : 'todo')) : null,
    };
  }
  if (!marked.length && top.every((r) => r.opens && (r.opens.file || r.opens.attachment))) return { kind: 'files', n: top.length };
  return null;
}

function subLine(records, rows, facts) {
  const binds = records.map(bindOf);
  if (records.length === 1 && binds[0] && binds[0].kind === 'steps') {
    const r = facts('run', binds[0].id);
    const state = r ? r.state : undefined;
    if (ENDED_DONE.has(state)) return 'Done';
    if (state === 'failed') return 'Failed';
    if (state === 'stopped') return 'Stopped';
    const steps = facts('steps', binds[0].id);
    if (!Array.isArray(steps) || !steps.length) return '';
    const n = steps.length;
    let k = steps.findIndex((s) => s.state === 'working' || s.state === 'needs-you');
    if (k < 0) k = steps.findIndex((s) => s.state !== 'done' && s.state !== 'skipped');
    return `Step ${k < 0 ? n : k + 1} of ${n}`;
  }
  if (records.length === 1 && binds[0] && binds[0].kind === 'group' && binds[0].each) {
    const g = facts('group', binds[0].id);
    if (!g) return '';
    if (g.planning) return 'Planning';
    return g.total === 1 ? '1 run' : `${g.total} runs, one after another`;
  }
  if (records.length && binds.every((b) => b && b.kind === 'files')) {
    const lists = binds.map((b) => facts('files', b.id));
    if (!lists.every(Array.isArray)) return '';
    const n = lists.reduce((sum, f) => sum + f.length, 0);
    return n === 0 ? 'No files' : plural(n, 'file');
  }
  const files = rows.filter((r) => r.opens && r.opens.file).length;
  if (files) return plural(files, 'file');
  return '';
}

export function widgetView(widget, facts, { holds = {}, folded = false } = {}) {
  const w = widget || {};
  const read = typeof facts === 'function' ? facts : () => undefined;
  const records = rowsOf(w);
  const built = [];
  for (const row of records) {
    const b = bindOf(row);
    built.push(...(b ? boundRows(row, b, read(b.kind, b.id)) : writtenRows(row)));
  }
  const all = built.map((x) => x.row);
  const sub = subLine(records, all, read);
  let rows = all;
  let more = 0;
  let moreOpens = null;
  if (built.length > CHAT_WIDGET_LIMITS.shownRows) {
    const keep = CHAT_WIDGET_LIMITS.shownRows - 1;
    rows = all.slice(0, keep);
    more = built.length - keep;
    const hit = built.slice(keep).find((x) => x.source);
    moreOpens = hit ? { ...hit.source } : null;
  }
  const held = holds && typeof holds === 'object' ? holds : {};
  const buttons = (Array.isArray(w.buttons) ? w.buttons.filter(Boolean) : []).map((btn) => {
    const key = `${w.id}/${btn.id}`;
    const h = Object.hasOwn(held, key) ? held[key] : null;
    return { id: btn.id, label: btn.label, state: h && HELD.has(h.state) ? h.state : 'ready' };
  });
  return { id: w.id, title: w.title, sub, folded: folded === true, hero: rowsHero(all), rows, more, moreOpens, buttons };
}

export function widgetTier(view) {
  if (view && Array.isArray(view.buttons) && view.buttons.length) return 1;
  return (view && Array.isArray(view.rows) ? view.rows : []).some((r) => LIVE_MARKS.has(r.mark)) ? 2 : 3;
}

export function widgetMark(view) {
  const marks = new Set((view && Array.isArray(view.rows) ? view.rows : []).map((r) => r && r.mark));
  return MARK_ORDER.find((m) => marks.has(m)) ?? null;
}
