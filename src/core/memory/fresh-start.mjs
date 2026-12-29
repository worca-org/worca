import { lstatSync, readdirSync, realpathSync, rmdirSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { isObj } from '../../shared/is.mjs';
import { pathInside, realOrNullSync } from '../fs-scope.mjs';
import { worktreeEntryOfSync } from '../git-pointer.mjs';
import { codeCopy, worcaHome } from '../home.mjs';
import { removeFolderTreeSync } from '../real-folder.mjs';
import { readRegularTextSync } from '../regular-file.mjs';
import { closeDefragmentWork, renameOwnHindsight } from './close-defragment.mjs';
import { OLD_RULES_REL, isOldRulesFolder, leftoverOf } from './old-mount.mjs';

export { closeDefragmentWork };

export const FRESH_START_KEY = 'memory-fresh-start';

const HOME_FOLDERS = Object.freeze(['global', 'projects', '.state', '.history', '.proposals']);
const TEAM_PROJECT_ENTRIES = Object.freeze(['team.json', 'sync.json', 'seed.json', 'outbox', 'inflight', 'status', 'worktree']);
const TEAM_FOLDERS = Object.freeze(['locks', 'offers', 'available']);
const RUN_FOLDERS = Object.freeze(['memory', 'memory-loaded', 'memory-loads']);
const RUN_LEDGER = 'memory.json';
const HOUSE_BRIEF = 'house-brief.json';
const COPIES_THAT_MAY_LEAVE_THE_HOME = Object.freeze(['clone', 'installed']);

const objectIn = (text) => { try { const value = JSON.parse(text); return isObj(value) ? value : null; } catch { return null; } };
const listIn = (value) => (Array.isArray(value) ? value : []);

function readRecord(db) {
  const stored = objectIn(db.prepare('SELECT data FROM store_meta WHERE key = ?').get(FRESH_START_KEY)?.data);
  return stored && { ...stored, projects: listIn(stored.projects), ids: listIn(stored.ids), left: listIn(stored.left) };
}

function writeRecord(db, record) {
  db.prepare(`INSERT INTO store_meta (key, kind, data) VALUES (?, 'migration', ?)
    ON CONFLICT (key) DO UPDATE SET kind = excluded.kind, data = excluded.data`).run(FRESH_START_KEY, JSON.stringify(record));
}

function inTransaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

function inSavepoint(db, name, work) {
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = work();
    db.exec(`RELEASE ${name}`);
    return { result };
  } catch (err) {
    // Why: A full disk can end the whole transaction: what follows would then be written without one.
    if (!db.isTransaction) throw err;
    db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
    return { why: err?.message || String(err) };
  }
}

function closeRows(db, atFirst = {}) {
  const { rowsWhy, ...before } = readRecord(db) ?? { state: 'pending', rows: 'open', projects: [], ids: [], left: [] };
  const { result, why } = inSavepoint(db, 'close_defragment', () => closeDefragmentWork(db));
  const known = new Set(before.projects.map((project) => project?.key));
  writeRecord(db, {
    ...before,
    ...atFirst,
    rows: result ? 'closed' : 'open',
    projects: [...before.projects, ...(result?.projects ?? []).filter((project) => !known.has(project.key))],
    ids: [...new Set([...before.ids, ...(result?.ids ?? [])])],
    ...(result ? {} : { rowsWhy: why }),
  });
}

export function beginFreshStart(db) {
  const { result: renamed, why: renameWhy } = inSavepoint(db, 'own_hindsight', () => renameOwnHindsight(db));
  closeRows(db, { state: 'pending', ...(renamed ? { renamed } : {}), ...(renameWhy ? { renameWhy } : {}) });
}

const nothingThere = (err) => err?.code === 'ENOENT' || err?.code === 'ENOTDIR';
function entryAt(path) {
  try { return lstatSync(path); } catch (err) { if (nothingThere(err)) return null; throw err; }
}
const isRealFolder = (path) => { try { return !!entryAt(path)?.isDirectory(); } catch { return false; } };

const REASONS = { EACCES: 'no permission', EPERM: 'no permission', EROFS: 'the disk is read-only', EBUSY: 'in use by another program', ENOTDIR: 'a link stands in the way' };
const reasonFor = (err) => REASONS[err?.code] ?? (err?.message || 'it is still there');

const MOST_FAILURES = 5;
const MOST_TRIES = 10_000;
const FAILURE_WAIT_MS = 20;
const shortWait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, FAILURE_WAIT_MS);

class OldMemory {
  constructor({ home, first, leftBefore }) {
    this.home = home;
    this.first = first;
    this.leftBefore = new Set(leftBefore.map((entry) => entry?.path));
    this.left = new Map();
  }

  leave(path, why) { this.left.set(path, why); return false; }

  entriesOf(dir) {
    try { return entryAt(dir)?.isDirectory() ? readdirSync(dir, { withFileTypes: true }) : []; } catch (err) {
      if (!nothingThere(err)) this.leave(dir, reasonFor(err));
      return [];
    }
  }

  foldersIn(dir) { return this.entriesOf(dir).filter((entry) => entry.isDirectory()).map((entry) => join(dir, entry.name)); }

  folderOfHome(name) {
    const path = join(this.home, name);
    try { if (entryAt(path)?.isSymbolicLink()) { this.leave(path, 'a link, and links are not followed'); return null; } } catch (err) { this.leave(path, reasonFor(err)); return null; }
    return path;
  }

  remove(base, path) {
    let failures = 0;
    let last = null;
    for (let tries = 0; tries < MOST_TRIES && failures < MOST_FAILURES; tries += 1) {
      try {
        if (!entryAt(path)) return true;
        // Why: It can end early when another start removes the same folder, so only a look at the path itself counts.
        removeFolderTreeSync(base, path);
      } catch (err) {
        last = err;
        failures += 1;
        shortWait();
      }
    }
    return this.leave(path, reasonFor(last));
  }

  removeNamed(dir, names) {
    for (const { name } of this.entriesOf(dir)) if (names.includes(leftoverOf(name) ?? name)) this.remove(this.home, join(dir, name));
  }

  removeIfEmpty(dir) { try { rmdirSync(dir); } catch {} }

  mayTouchOutside(path) {
    return COPIES_THAT_MAY_LEAVE_THE_HOME.includes(codeCopy().kind) || pathInside(dirname(this.home), path, { strict: true });
  }

  removeNotes() {
    const memory = this.folderOfHome('memory');
    if (memory) this.removeNamed(memory, HOME_FOLDERS);
    this.remove(this.home, join(this.home, 'memory-usage'));
    this.remove(this.home, join(this.home, 'ask', 'memory'));
  }

  removeTeamNotes() {
    const team = this.folderOfHome('team-memory');
    if (!team) return;
    const projects = join(team, 'projects');
    for (const project of this.foldersIn(projects)) {
      if (!this.forgetWorktree(join(project, 'worktree'))) continue;
      this.removeNamed(project, TEAM_PROJECT_ENTRIES);
      this.removeIfEmpty(project);
    }
    if (isRealFolder(projects)) this.removeIfEmpty(projects);
    this.removeNamed(team, TEAM_FOLDERS);
    if (isRealFolder(team)) this.removeIfEmpty(team);
  }

  forgetWorktree(tree) {
    const entry = isRealFolder(tree) ? worktreeEntryOfSync(tree) : null;
    if (!entry || basename(dirname(entry)) !== 'worktrees' || !this.mayTouchOutside(entry)) return true;
    if (!this.remove(dirname(dirname(entry)), entry)) return this.leave(tree, 'its entry in the Git folder of the project could not be removed');
    this.removeIfEmpty(dirname(entry));
    return true;
  }

  removeFromStore() {
    const store = this.folderOfHome('store');
    if (!store) return;
    for (const folder of this.foldersIn(store)) {
      const places = basename(folder) === 'workspaces' ? this.foldersIn(folder) : [folder];
      for (const place of places) for (const run of this.foldersIn(join(place, 'pipelines'))) this.removeFromRun(run);
      if (places[0] === folder) this.removeHouseBrief(folder);
    }
  }

  removeHouseBrief(project) {
    for (const { name } of this.entriesOf(project)) {
      const path = join(project, name);
      if ((leftoverOf(name) ?? name) === HOUSE_BRIEF && (this.first || this.leftBefore.has(path))) this.remove(this.home, path);
    }
  }

  removeFromRun(run) {
    for (const entry of this.entriesOf(run)) {
      const path = join(run, entry.name);
      const leftover = leftoverOf(entry.name);
      if (entry.name === RUN_LEDGER) this.removeLedger(run, path);
      else if (RUN_FOLDERS.includes(entry.name) ? entry.isDirectory() : [...RUN_FOLDERS, RUN_LEDGER].includes(leftover)) this.remove(this.home, path);
    }
  }

  removeLedger(run, path) {
    let ledger = null;
    try { ledger = objectIn(readRegularTextSync(path)); } catch (err) { if (!nothingThere(err) && err?.code !== 'EINVAL') this.leave(path, reasonFor(err)); }
    if (!ledger || !Object.hasOwn(ledger, 'baseline') || !Object.hasOwn(ledger, 'dirs')) return;
    const checkouts = this.oldCheckoutsIn(ledger, run);
    if (checkouts.map(({ base, checkout }) => this.removeRules(base, checkout)).every(Boolean)) this.remove(this.home, path);
  }

  oldCheckoutsIn(ledger, run) {
    const id = /(?:^|-)([0-9a-f]{8})$/i.exec(basename(run))?.[1];
    if (!id) return [];
    const checkoutRel = join('.worca-cc', 'worktrees', id);
    const end = join(sep, checkoutRel, ...OLD_RULES_REL.split('/'));
    const named = [ledger.mount, ledger.rules].filter((path) => typeof path === 'string' && path.length > end.length && path.endsWith(end) && resolve(path) === path);
    return [...new Set(named)].map((path) => path.slice(0, -end.length)).map((project) => ({ base: pathInside(this.home, project) ? this.home : project, checkout: join(project, checkoutRel) }))
      .filter(({ checkout }) => isRealFolder(checkout));
  }

  removeRules(base, checkout) {
    const shown = join(checkout, ...OLD_RULES_REL.split('/'));
    try {
      const top = realOrNullSync(checkout);
      const parent = realOrNullSync(dirname(shown));
      if (!top || !parent) return true;
      const root = realpathSync.native(base);
      const rules = join(parent, basename(shown));
      if (!entryAt(rules)?.isDirectory()) return true;
      const names = readdirSync(rules);
      if (!isOldRulesFolder({ names, gitignore: this.smallTextAt(join(rules, '.gitignore')) })) return true;
      if (!pathInside(top, parent)) return this.leave(shown, 'a link leads out of the checkout');
      if (!pathInside(root, rules) || (root !== this.home && !this.mayTouchOutside(root))) return this.leave(shown, 'outside the folder of this data');
      // Why: .gitignore proves whose folder it is, so it goes last: a start that is cut off here can be finished by the next one.
      return names.filter((name) => name !== '.gitignore').every((name) => this.remove(root, join(rules, name))) && this.remove(root, rules);
    } catch (err) { return nothingThere(err) || this.leave(shown, reasonFor(err)); }
  }

  smallTextAt(path) { try { return readRegularTextSync(path, { maxBytes: 16 }); } catch { return null; } }

  removeFromCheckouts() {
    const runs = this.folderOfHome('runs');
    if (!runs) return;
    for (const run of this.foldersIn(runs)) {
      for (const checkout of [run, join(run, 'work'), ...this.foldersIn(join(run, 'repos'))]) if (isRealFolder(checkout)) this.removeRules(this.home, checkout);
    }
  }

  removePlannedFiles(ids) {
    for (const id of ids) if (typeof id === 'string' && /^[A-Za-z0-9_-]+$/.test(id)) this.remove(this.home, join(this.home, 'scheduled', id));
  }
}

function removeOldMemory(record) {
  const old = new OldMemory({ home: realpathSync.native(worcaHome()), first: record.state === 'pending', leftBefore: record.left });
  old.removeNotes();
  old.removeTeamNotes();
  old.removeFromStore();
  old.removeFromCheckouts();
  old.removePlannedFiles(record.ids);
  return [...old.left].map(([path, why]) => ({ path, why }));
}

function passOverFiles(db, { last = false } = {}) {
  const before = readRecord(db);
  if (!before) return;
  const left = removeOldMemory(before);
  inTransaction(db, () => {
    const now = readRecord(db);
    if (!now || now.state !== before.state || now.ids.length !== before.ids.length) return;
    writeRecord(db, { ...now, state: last ? 'done' : now.state === 'pending' ? 'removed' : now.state, left });
  });
}

let filesAreForOthers = false;
export function leaveFilesToOthers() { filesAreForOthers = true; }

const quietly = (work) => { try { return work(); } catch { return null; } };

function closeRowsWhenOpen(db) {
  if (readRecord(db)?.rows === 'closed') return false;
  return inTransaction(db, () => {
    if (readRecord(db)?.rows === 'closed') return false;
    closeRows(db);
    return readRecord(db).rows === 'closed';
  });
}

export function finishFreshStart(db) {
  const closedNow = quietly(() => closeRowsWhenOpen(db));
  if (filesAreForOthers) return;
  quietly(() => { if (closedNow || readRecord(db)?.state === 'pending') passOverFiles(db); });
}

export function closeRowsOnceMore(db) {
  if (readRecord(db)?.state !== 'done') inTransaction(db, () => closeRows(db));
}

export function lookOnceMore(db) {
  if (readRecord(db)?.state !== 'done') {
    inTransaction(db, () => closeRows(db));
    passOverFiles(db, { last: true });
  } else if (readRecord(db).left.length) passOverFiles(db);
}

export function tryLeftAgain(db) {
  if (readRecord(db)?.left.length) passOverFiles(db);
  const { left = [], rowsWhy = null } = readRecord(db) ?? {};
  return { left, rowsWhy };
}
