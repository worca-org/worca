import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { chmod, lstat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isObj } from '../../shared/is.mjs';
import { MEMORY_MAX_CHARS, MEMORY_MAX_LINES } from '../../shared/memory-list.mjs';
import { isNoProjectKey } from '../../shared/no-project.mjs';
import { PROJECT_KEY_RE } from '../../shared/project-key.mjs';
import { writeFileAtomic } from '../fs-atomic.mjs';
import { worcaHome } from '../home.mjs';
import { readJsonToChange } from '../json-store.mjs';
import { withLock } from '../metrics/lock.mjs';
import { PASSES, readRegularTextSync } from '../regular-file.mjs';
import { holdsKey } from '../secret-scan.mjs';

const EVERYWHERE = 'everywhere';
const YOU = 'you';
const HINDSIGHT = 'hindsight';
const HINDSIGHT_NAME = 'Hindsight';
const CHAT_NAME = 'the chat';
const UNNAMED_AGENT = 'an agent';
const WHY_MAX_CHARS = 200;
const REMOVED_MAX = 200;
const READ_TRIES = 3;
const PERSON_WAIT_MS = 10_000;
const FIX_WAIT_MS = 5_000;

const SAY = {
  empty: () => 'Write the memory first.',
  long: ({ length }) => `One memory is one line of at most ${MEMORY_MAX_CHARS} characters. This one has ${length}.`,
  full: () => `This list has ${MEMORY_MAX_LINES} lines, that is the most. Forget one first.`,
  twice: () => 'This is already in the list.',
  secret: () => 'This looks like a key or password. It was not saved.',
  stale: () => 'This line has changed in the meantime. Look at it again.',
  gone: () => 'This line is not in the list any more.',
  nothing: () => 'There is nothing to change back in this line.',
  locked: () => 'You changed this line back, so no agent may touch it.',
  site: () => 'An agent may not add a link to a website.',
  why: () => 'A fix needs one sentence that says why.',
  busy: () => 'The list is being written right now. Try again.',
  forgotten: () => 'You deleted this line, so it stays out.',
  damaged: ({ path }) => `The memory file ${path} cannot be read. Repair or delete it.`,
};

class Refusal extends Error {
  constructor(code, detail = {}) {
    super(SAY[code](detail));
    this.name = 'Refusal';
    this.code = code;
    this.refused = code;
    this.say = this.message;
    this.where = detail.where;
    this.path = detail.path;
  }
}

const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cs}\0-\x08\x0e-\x1f\x7f-\x9f]/gu;

export function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(INVISIBLE, '').replace(/<!--|-->/g, ' ').replace(/\s+/g, ' ').trimStart().replace(/^(?:-(?: |$))+/, '').trimEnd();
}

const inOneCase = (text) => text.toLowerCase();

function checkedText(value) {
  const text = cleanText(value);
  if (!text) throw new Refusal('empty');
  if (holdsKey(text)) throw new Refusal('secret');
  if (text.length > MEMORY_MAX_CHARS) throw new Refusal('long', { length: text.length });
  return text;
}

function checkedWhy(value) {
  const why = cleanText(value);
  if (!why) throw new Refusal('why');
  if (holdsKey(why)) throw new Refusal('secret');
  return why.length > WHY_MAX_CHARS ? `${cleanText(why.slice(0, WHY_MAX_CHARS - 1))}…` : why;
}

function agentName(by) {
  const name = cleanText(by);
  return !name || inOneCase(name) === YOU ? UNNAMED_AGENT : name;
}

function hostOf(authority) {
  const afterLogin = inOneCase(authority.slice(authority.lastIndexOf('@') + 1));
  const [host] = /^(?:\[[^\]]*\]|[^:,;!()[\]{}<>'"`*]*)/.exec(afterLogin);
  return host.replace(/^www\./, '').replace(/\.+$/, '');
}

function hostsIn(text) {
  return [...text.matchAll(/(?:https?:\/\/|\bwww\.)(?=([^\s/?#\\]*))/gi)].map(([, authority]) => hostOf(authority)).filter(Boolean);
}

function refuseNewSite(text, before = '') {
  const known = new Set(hostsIn(before));
  if (hostsIn(text).some((host) => !known.has(host))) throw new Refusal('site');
}

const memoryFolder = () => join(worcaHome(), 'memory');

function filesOf(where) {
  const allowed = where === EVERYWHERE || (typeof where === 'string' && PROJECT_KEY_RE.test(where) && !isNoProjectKey(where));
  if (!allowed) throw new TypeError(`not a memory list: ${where}`);
  return { text: join(memoryFolder(), `${where}.md`), json: join(memoryFolder(), `${where}.json`) };
}

const projectLists = (projectKeys) => [...new Set([projectKeys].flat())].filter((key) => key && !isNoProjectKey(key));

const dayOf = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
const today = () => dayOf(new Date());

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const RUN_ID = /^[\w-]+$/;
const LINE_ID = /^[0-9a-z]{4}$/;
const stringsIn = (value, fits = /./) => (Array.isArray(value) ? value.filter((v) => typeof v === 'string' && fits.test(v)) : []);
const stringOr = (value, other) => (typeof value === 'string' ? value : other);

const KEPT_BEFORES = 2;
function stateOf({ text, from, at, runs, proof, locked, was }, befores = KEPT_BEFORES) {
  return {
    text,
    from: from === HINDSIGHT ? HINDSIGHT : YOU,
    at: DAY.test(at) ? at : today(),
    runs: stringsIn(runs, RUN_ID),
    proof: stringsIn(proof),
    locked: locked === true,
    was: was && befores ? { ...stateOf(was, befores - 1), by: stringOr(was.by, UNNAMED_AGENT), why: stringOr(was.why, ''), changedAt: stringOr(was.changedAt, '') } : null,
  };
}

const beforeChange = (state, by, why = '') => ({ ...state, by, why, changedAt: new Date().toISOString() });
const entryOf = ({ text, locked, was, proof }) => ({ text, locked, was, proof });

const hashOf = (value) => createHash('sha256').update(value).digest('hex');
const revOf = ({ text, was, locked }, removedAt) => hashOf(JSON.stringify([text, was, locked, removedAt])).slice(0, 12);

function freeId(text, taken) {
  for (let n = 0; ; n += 1) {
    const id = (parseInt(hashOf(`${n}\n${text}`).slice(0, 12), 16) % 36 ** 4).toString(36).padStart(4, '0');
    if (!taken.has(id)) return id;
  }
}

function textAt(path) {
  try { return readRegularTextSync(path); } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw new Refusal(PASSES.has(err?.code) ? 'busy' : 'damaged', { path });
  }
}

const isEntry = (value) => isObj(value) && typeof value.text === 'string'
  && [value.was, value.prior].every((older) => older === undefined || older === null || isEntry(older));
const isRemoval = (value) => isObj(value) && LINE_ID.test(value.id) && isEntry(value.line);
const isHistory = (value) => value.version === 1 && isObj(value.lines) && Object.values(value.lines).every(isEntry)
  && Array.isArray(value.removed) && value.removed.every(isRemoval);

function historyAt(path) {
  try {
    const text = textAt(path);
    // Why: Worca never writes a blank file, and taking it for "no history" would lose every lock and removed line.
    if (text !== null && !text.trim()) throw new Refusal('damaged', { path });
    const { lines = {}, removed = [] } = text === null ? {} : readJsonToChange(path, { follow: false, holds: isHistory });
    return { lines, removed: removed.map(({ id, line, by, why, at }) => ({ id, line: stateOf(line), by: stringOr(by, UNNAMED_AGENT), why: stringOr(why, ''), at: stringOr(at, '') })), damaged: null };
  } catch (err) {
    if (err.refused === 'busy') throw err;
    return { lines: {}, removed: [], damaged: path };
  }
}

const MARK = /^([0-9a-z]{4}) (you|hindsight) (\d{4}-\d{2}-\d{2})((?: [\w-]+)*)$/;

function markIn(comment) {
  const [, id, from, at, runs] = MARK.exec(comment.trim().replace(/\s+/g, ' ')) ?? [];
  return id ? { id, from, at, runs: runs.split(' ').filter(Boolean) } : null;
}

function rowOf(raw) {
  const body = /^-\s+([^]*)$/.exec(raw)?.[1].trimEnd() ?? '';
  const cut = body.endsWith('-->') ? body.lastIndexOf('<!--') : -1;
  const text = cleanText(cut < 0 ? body : body.slice(0, cut));
  return text ? { raw, text, mark: cut < 0 ? null : markIn(body.slice(cut + 4, -3)) } : { raw };
}

const rowText = ({ raw, left, isCopy, id, state }) => (!state || (left && !isCopy) ? raw : `- ${state.text} <!-- ${[id, state.from, state.at, ...state.runs].join(' ')} -->`);

function handWrittenOn(path) {
  try { return dayOf(lstatSync(path).mtime); } catch { return today(); }
}

function entryBehind({ text, mark }, { lines, damaged }) {
  if (damaged) return {};
  const entry = Object.hasOwn(lines, mark.id) ? lines[mark.id] : null;
  return [entry, entry?.prior].find((kept) => kept?.text === text);
}

function nameRows(items, history, day) {
  const matched = new Set();
  for (const row of items) {
    const entry = row.mark && entryBehind(row, history);
    if (!entry) continue;
    const { id, ...mark } = row.mark;
    row.isCopy = matched.has(id);
    if (row.isCopy) continue;
    matched.add(id);
    Object.assign(row, { id, state: stateOf({ ...entry, ...mark, text: row.text }) });
  }
  const taken = new Set([...matched, ...history.removed.map(({ id }) => id)]);
  for (const row of items.filter(({ id }) => !id)) {
    Object.assign(row, { id: freeId(row.text, taken), state: stateOf({ text: row.text, from: YOU, at: day }) });
    taken.add(row.id);
  }
  return taken;
}

function whyLeftOut(text) {
  if (holdsKey(text)) return 'secret';
  return text.length > MEMORY_MAX_CHARS ? 'long' : null;
}

function parsed({ where, files, raw, history, day }) {
  const rows = (raw ?? '').replace(/^\uFEFF/, '').split(/\r?\n/).map(rowOf);
  const items = rows.filter(({ text }) => text);
  const taken = nameRows(items, history, day);
  const loaded = [];
  for (const row of items) {
    row.left = whyLeftOut(row.text) ?? (loaded.length < MEMORY_MAX_LINES ? null : 'past');
    if (!row.left) loaded.push(row);
  }
  const standing = new Set(items.map(({ id }) => id));
  const removed = history.removed.filter(({ id }) => !standing.has(id));
  return { where, files, raw, history, day, rows, items, taken, loaded, removed };
}

function openList(where) {
  const files = filesOf(where);
  let raw = textAt(files.text);
  for (let tries = 1; ; tries += 1) {
    const history = historyAt(files.json);
    const again = textAt(files.text);
    if (again === raw || tries === READ_TRIES) return parsed({ where, files, raw, history, day: handWrittenOn(files.text) });
    raw = again;
  }
}

function openToChange(where) {
  const list = openList(where);
  if (list.history.damaged) throw new Refusal('damaged', { where, path: list.history.damaged });
  return list;
}

function lineShown({ id, state }) {
  const { text, from, at, runs, proof, locked, was } = state;
  return { id, rev: revOf(state), text, from, at, runs, proof, locked, was: was && { text: was.text, by: was.by, why: was.why, at: was.changedAt } };
}

const removedShown = ({ id, line, by, why, at }) => ({ id, rev: revOf(line, at), text: line.text, from: line.from, by, why, at });

function listShown({ loaded, removed, items, history }) {
  return {
    lines: loaded.map(lineShown),
    removed: removed.map(removedShown),
    max: MEMORY_MAX_LINES,
    left: items.filter(({ left }) => left).map(({ text, left }) => ({ text, why: left })),
    damaged: history.damaged,
  };
}

export function readList(where) {
  return listShown(openList(where));
}

function listOrNull(where) {
  try { return readList(where); } catch { return null; }
}

function historyAfter({ history, removed }, rows, gone) {
  const lines = {};
  for (const { id, state, before, left, mark, isCopy } of rows) {
    if (left && mark && !isCopy && Object.hasOwn(history.lines, mark.id)) lines[mark.id] ??= history.lines[mark.id];
    if (state && !left) lines[id] = { ...entryOf(state), ...(before && { prior: entryOf(before) }) };
  }
  for (const { id, line } of gone) lines[id] = entryOf(line);
  return { version: 1, lines, removed: [...gone, ...removed].slice(0, REMOVED_MAX) };
}

function textAfter({ raw }, rows) {
  const lineEnd = raw?.includes('\r\n') ? '\r\n' : '\n';
  const text = rows.map(rowText).join(lineEnd);
  return !text || text.endsWith(lineEnd) ? text : text + lineEnd;
}

const EDITED_BY_HAND = Symbol('edited by hand');

// Why: The JSON goes first and keeps the state before, so a stop between the two files leaves the old line complete.
async function store(list, rows, gone = []) {
  const { files } = list;
  const history = historyAfter(list, rows, gone);
  const raw = textAfter(list, rows);
  const beforeRename = () => { if (textAt(files.text) !== list.raw) throw EDITED_BY_HAND; };
  await writeFileAtomic(files.json, `${JSON.stringify(history, null, 2)}\n`, { mode: 0o600 });
  await writeFileAtomic(files.text, raw, { mode: 0o600, beforeRename });
  return parsed({ ...list, raw, history: { ...history, damaged: null } });
}

function answerFor({ id, undo }, list) {
  const shown = listShown(list);
  const find = (wanted) => shown.lines.find((line) => line.id === wanted) ?? shown.removed.find((line) => line.id === wanted);
  const steps = undo.filter(([, step]) => find(step)).map(([what, step]) => ({ where: list.where, do: what, id: step, rev: find(step).rev }));
  return { list: shown, line: find(id) ?? null, undo: steps };
}

async function madeFolder() {
  const folder = memoryFolder();
  try { await mkdir(folder, { recursive: true, mode: 0o700 }); } catch (err) {
    throw PASSES.has(err.code) ? err : new Refusal('damaged', { path: folder });
  }
  await chmod(folder, 0o700).catch(() => {});
  return folder;
}

async function freeLockPath() {
  const lock = join(await madeFolder(), '.lock');
  const there = await lstat(lock).catch((err) => { if (err.code !== 'ENOENT') throw new Refusal('busy'); return null; });
  if (there && !there.isFile()) throw new Refusal('busy');
  return lock;
}

async function underLock(until, edit) {
  const lock = await freeLockPath();
  return withLock(lock, async () => {
    for (;;) {
      if (Date.now() >= until) throw new Refusal('busy');
      const next = edit();
      try {
        return answerFor(next, next.rows ? await store(next.list, next.rows, next.gone) : next.list);
      } catch (err) { if (err !== EDITED_BY_HAND) throw err; }
    }
  }, { timeoutMs: until - Date.now(), mode: 0o600 });
}

let queue = Promise.resolve();
function inTurn(waitMs, work) {
  const until = Date.now() + waitMs;
  return new Promise((resolve, reject) => {
    let tooLate = false;
    const timer = setTimeout(() => { tooLate = true; reject(new Refusal('busy')); }, waitMs);
    queue = queue.then(async () => {
      clearTimeout(timer);
      if (!tooLate) await work(until).then(resolve, reject);
    });
  });
}

function refusalBehind(err) {
  if (err instanceof Refusal) return err;
  return err?.code === 'LOCK_TIMEOUT' || PASSES.has(err?.code) ? new Refusal('busy') : null;
}

async function change(where, waitMs, checked) {
  filesOf(where);
  try {
    const edit = checked();
    return await inTurn(waitMs, (until) => underLock(until, edit));
  } catch (err) {
    const refusal = refusalBehind(err);
    if (!refusal) throw err;
    return { refused: refusal.refused, say: refusal.say, list: listOrNull(refusal.where ?? where) };
  }
}

function refuseTwice({ where, items }, text, ownId) {
  const wanted = inOneCase(text);
  if (items.some((row) => row.id !== ownId && inOneCase(row.text) === wanted)) throw new Refusal('twice', { where });
}

function refuseFull({ where, loaded }) {
  if (loaded.length >= MEMORY_MAX_LINES) throw new Refusal('full', { where });
}

function lineWith({ loaded }, id) {
  const row = loaded.find((line) => line.id === id);
  if (!row) throw new Refusal('gone');
  return row;
}

function lineAsSeen(list, id, rev) {
  const row = lineWith(list, id);
  if (revOf(row.state) !== rev) throw new Refusal('stale');
  return row;
}

function ownLineOfHindsight(list, { id, rev }) {
  const { state } = lineWith(list, id);
  if (state.from !== HINDSIGHT) throw new Refusal('gone');
  if (state.locked) throw new Refusal('locked');
  return lineAsSeen(list, id, rev);
}

function refuseForgotten({ removed }, text) {
  const wanted = inOneCase(text);
  if (removed.some(({ by, line }) => by === YOU && inOneCase(line.text) === wanted)) throw new Refusal('forgotten');
}

function insertAt(rows, isOlder) {
  const older = rows.findIndex((row) => row.id && isOlder(row));
  if (older >= 0) return older;
  const last = rows.findLastIndex(({ id }) => id);
  return 1 + (last >= 0 ? last : rows.findLastIndex(({ raw }) => raw.trim()));
}

const withRow = (rows, row, isOlder) => rows.toSpliced(insertAt(rows, isOlder), 0, row);

function changed(list, row, state, undo = [['back', row.id]]) {
  const next = { ...row, state: stateOf(state), before: row.state };
  return { list, rows: list.rows.map((other) => (other === row ? next : other)), id: row.id, undo };
}

const removalOf = ({ id, state }, by, why = '') => ({ id, line: state, by, why, at: new Date().toISOString() });
const without = (rows, row) => rows.filter((other) => other !== row);

function removed(list, row, by, why) {
  return { list, rows: without(list.rows, row), gone: [removalOf(row, by, why)], id: row.id, undo: [['back', row.id]] };
}

export function addLine(where, { text, from, runs, proof, instead = null } = {}) {
  const byHindsight = from === HINDSIGHT;
  return change(where, PERSON_WAIT_MS, () => {
    const next = checkedText(text);
    if (byHindsight) refuseNewSite(next);
    return () => {
      const list = openToChange(where);
      const old = instead && (byHindsight ? ownLineOfHindsight(list, instead) : lineAsSeen(list, instead.id, instead.rev));
      refuseTwice(list, next, old?.id);
      if (byHindsight) refuseForgotten(list, next);
      if (!old) refuseFull(list);
      const id = freeId(next, list.taken);
      const row = { id, state: stateOf({ text: next, from, at: today(), runs, proof }) };
      return {
        list,
        rows: withRow(without(list.rows, old), row, () => true),
        gone: old ? [removalOf(old, byHindsight ? HINDSIGHT_NAME : YOU, `Replaced by: ${next}`)] : [],
        id,
        undo: [['forget', id], ...(old ? [['back', old.id]] : [])],
      };
    };
  });
}

export function changeLine(where, id, { text, rev } = {}) {
  return change(where, PERSON_WAIT_MS, () => {
    const next = checkedText(text);
    return () => {
      const list = openToChange(where);
      const row = lineAsSeen(list, id, rev);
      if (row.text === next) return { list, id, undo: [] };
      refuseTwice(list, next, id);
      return changed(list, row, { text: next, from: YOU, at: today(), was: beforeChange(row.state, YOU) });
    };
  });
}

export function forgetLine(where, id, { rev } = {}) {
  return change(where, PERSON_WAIT_MS, () => () => {
    const list = openToChange(where);
    return removed(list, lineAsSeen(list, id, rev), YOU);
  });
}

function openedOrRefusal(where) {
  try { return openList(where); } catch (err) {
    if (!(err instanceof Refusal)) throw err;
    err.where = where;
    return err;
  }
}

function findLine(lists, text) {
  const opened = lists.map(openedOrRefusal);
  const list = opened.find(({ loaded }) => loaded?.some((line) => line.text === text));
  if (!list) throw opened.find((one) => one instanceof Refusal) ?? new Refusal('gone');
  if (list.history.damaged) throw new Refusal('damaged', { where: list.where, path: list.history.damaged });
  return { list, row: list.loaded.find((line) => line.text === text) };
}

function wasAfterFix({ was, ...state }, next, by, why) {
  if (!was || was.by === YOU) return beforeChange({ ...state, was }, by, why);
  return was.text === next ? null : beforeChange(was, by, why);
}

export function fixLine(projectKeys, { old, now, why, by, everywhere = true } = {}) {
  const lists = [...projectLists(projectKeys), ...(everywhere ? [EVERYWHERE] : [])];
  const agent = agentName(by);
  return change(lists[0] ?? EVERYWHERE, agent === CHAT_NAME ? PERSON_WAIT_MS : FIX_WAIT_MS, () => {
    const reason = checkedWhy(why);
    const wrong = cleanText(old);
    const next = now === null ? null : checkedText(now);
    if (next === wrong) throw new Refusal('twice');
    if (next !== null) refuseNewSite(next, wrong);
    return () => {
      const { list, row } = findLine(lists, wrong);
      if (row.state.locked) throw new Refusal('locked', { where: list.where });
      if (next === null) return removed(list, row, agent, reason);
      refuseTwice(list, next, row.id);
      const was = wasAfterFix(row.state, next, agent, reason);
      return changed(list, row, { ...row.state, text: next, was }, was ? undefined : []);
    };
  });
}

function broughtBack(list, id, rev, instead) {
  const entry = list.removed.find((gone) => gone.id === id);
  if (!entry) throw new Refusal('gone');
  if (revOf(entry.line, entry.at) !== rev) throw new Refusal('stale');
  const newer = instead && lineAsSeen(list, instead.id, instead.rev);
  const text = checkedText(entry.line.text);
  refuseTwice(list, text, newer?.id);
  if (!newer) refuseFull(list);
  const state = stateOf({ ...entry.line, text, locked: entry.by !== YOU || entry.line.locked });
  return {
    list,
    rows: withRow(without(list.rows, newer), { id, state }, (row) => row.state.at <= state.at),
    gone: newer ? [removalOf(newer, YOU)] : [],
    id,
    undo: [['forget', id], ...(newer ? [['back', newer.id]] : [])],
  };
}

export function changeBack(where, id, { rev, instead = null } = {}) {
  return change(where, PERSON_WAIT_MS, () => () => {
    const list = openToChange(where);
    if (!list.loaded.some((line) => line.id === id)) return broughtBack(list, id, rev, instead);
    const row = lineAsSeen(list, id, rev);
    if (!row.state.was) throw new Refusal('nothing');
    const { by, ...before } = row.state.was;
    const text = checkedText(before.text);
    refuseTwice(list, text, id);
    if (by === YOU) return changed(list, row, { ...before, text }, []);
    return changed(list, row, { ...before, text, locked: true, was: beforeChange(row.state, YOU) });
  });
}

const INTRO = ['## Memory', 'Follow these. If the task says otherwise, the task wins.'];
const CAUTION = 'Do not look for mistakes. A wish is not wrong because you see it differently. A line under Everywhere is wrong only if it is wrong for every project.';
const HOW_TO_FIX = {
  agent: (fixFile) => (fixFile ? `Is a line wrong, and was it wrong before this run changed anything? Then fix it: write [{"old": "the line", "now": "the right line, at most ${MEMORY_MAX_CHARS} characters", "why": "one sentence"}] to ${fixFile}. "now": null removes it. ${CAUTION}` : null),
  helper: () => 'Is a line wrong? Tell the agent that started you. Do not look for mistakes.',
  chat: () => `Is a line wrong, and did your own work show it? When you answer the user, fix it with \`remember\`; after a [worca event] that is not the user's own answer, say which one and change nothing. ${CAUTION}`,
  reader: () => null,
};

function linesFor(where, onWarn) {
  try { return readList(where).lines; } catch (err) {
    try { onWarn?.(err.say ?? err.message); } catch {}
    return [];
  }
}

function nameFor(key, nameOf) {
  try { return cleanText(nameOf(key)) || key; } catch { return key; }
}

export function textForAgents(projectKeys, { reader = 'reader', fixFile, nameOf, onWarn } = {}) {
  const projects = projectLists(projectKeys);
  const headingOf = (key) => (projects.length > 1 ? `Project ${nameFor(key, nameOf)}` : 'This project');
  const blocks = [[EVERYWHERE, () => 'Everywhere'], ...projects.map((key) => [key, () => headingOf(key)])]
    .map(([where, heading]) => ({ heading, lines: linesFor(where, onWarn) }))
    .filter(({ lines }) => lines.length)
    .flatMap(({ heading, lines }) => ['', heading(), ...lines.map(({ text }) => `- ${text}`)]);
  if (!blocks.length) return '';
  const howToFix = (HOW_TO_FIX[reader] ?? HOW_TO_FIX.reader)(fixFile);
  return [...INTRO, ...(howToFix ? [howToFix] : []), ...blocks].join('\n');
}
