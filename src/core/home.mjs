import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export function defaultRoot() {
  // Why: On Windows homedir() ignores HOME: whoever sets HOME would get another, empty data folder.
  return process.env.HOME || process.env.USERPROFILE || homedir();
}

export function settingsFile() {
  const override = process.env.WORCA_SETTINGS_FILE;
  if (override && override.trim()) return resolve(override.trim());
  return join(defaultRoot(), '.worca-cc', 'settings.json');
}

export function homeGuarded() {
  return !!process.env.NODE_TEST_CONTEXT && !process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
}

const recordHome = (() => { try { return userInfo().homedir || ''; } catch { return ''; } })();

function realHomes() {
  const second = process.env.NODE_TEST_CONTEXT ? process.env.WORCA_TEST_REAL_HOME : '';
  return [recordHome, second].filter(Boolean);
}

function pathOnDisk(p) {
  let head = resolve(p);
  const rest = [];
  for (;;) {
    try { head = realpathSync.native(head); break; } catch {
      const up = dirname(head);
      if (up === head) break;
      rest.unshift(head.slice(up.length).replace(/^[\\/]+/, ''));
      head = up;
    }
  }
  return join(head, ...rest);
}

function canonicalPath(p) {
  const full = pathOnDisk(p);
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

const isInside = (path, folder) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

function rootNamedIn(file) {
  try {
    const root = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))?.root;
    return typeof root === 'string' && root.trim() ? root : '';
  } catch {
    return '';
  }
}

const lastRoots = new Map();
function lastRootNamedIn(file) {
  let stamp;
  try { const at = statSync(file); stamp = `${at.ino}|${at.mtimeMs}|${at.ctimeMs}|${at.size}`; } catch { return ''; }
  if (lastRoots.get(file)?.stamp !== stamp) lastRoots.set(file, { stamp, root: rootNamedIn(file) });
  return lastRoots.get(file).root;
}

function realDataFolders() {
  return realHomes().flatMap((home) => {
    const root = lastRootNamedIn(join(home, '.worca-cc', 'settings.json'));
    return [home, ...(root ? [resolve(root)] : [])].map((base) => join(base, '.worca-cc'));
  });
}

const OLD_RUN_FOLDERS = `${sep}.worca-cc${sep}worktrees${sep}`;

function entryKind(path) {
  try { const at = statSync(path); return at.isDirectory() ? 'folder' : 'file'; } catch { return null; }
}

function isLocalFolderUrl(url) {
  if (/^file:\/\//i.test(url) || /^[a-z]:[\\/]/i.test(url)) return true;
  return !url.includes('://') && !url.split('/')[0].includes(':');
}

function originUrls(gitConfig) {
  let text = '';
  try { text = readFileSync(gitConfig, 'utf8'); } catch {}
  const urls = [];
  let inOrigin = false;
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*\[\s*([\w.-]+)\s*(?:"([^"]*)")?\s*\]/.exec(line);
    if (header) inOrigin = header[1].toLowerCase() === 'remote' && header[2] === 'origin';
    const url = /^\s*url\s*=\s*(?:"([^"]*)"|([^#;]*))/i.exec(header ? line.slice(header[0].length) : line);
    if (inOrigin && url) urls.push((url[1] ?? url[2]).trim());
  }
  return urls.filter(Boolean);
}

export function copyKind(root, { dataFolders, tmps }) {
  const at = canonicalPath(root);
  const inRunFolder = dataFolders.map(canonicalPath).some((data) => isInside(at, data) && !isInside(at, join(data, 'projects')));
  if (inRunFolder || at.includes(OLD_RUN_FOLDERS)) return 'run-folder';
  if (tmps.some((tmp) => isInside(at, canonicalPath(tmp)))) return 'copy';
  const git = entryKind(join(root, '.git'));
  if (git === 'file') return 'worktree';
  if (git === 'folder') return originUrls(join(root, '.git', 'config')).some(isLocalFolderUrl) ? 'copy' : 'clone';
  return entryKind(join(root, 'test')) === 'folder' ? 'copy' : 'installed';
}

function tempFoldersAround(root) {
  const macTemp = process.platform === 'darwin' && /^\/private\/var\/folders\/[^/]+\/[^/]+\/T(?=\/|$)/.exec(canonicalPath(root));
  return [tmpdir(), '/tmp', '/var/tmp', ...(macTemp || [])];
}

let ownCopy = null;
export function codeCopy() {
  if (!ownCopy) {
    const root = pathOnDisk(fileURLToPath(new URL('../../', import.meta.url)));
    ownCopy = Object.freeze({ kind: copyKind(root, { dataFolders: realDataFolders(), tmps: tempFoldersAround(root) }), root });
  }
  return ownCopy;
}

const REFUSED_COPIES = Object.freeze({ 'run-folder': "a run's folder", worktree: 'a linked worktree', copy: 'a copied checkout' });

function entriesOf(dir) {
  try { return readdirSync(dir).map((name) => join(dir, name)); } catch { return []; }
}

function identityOf(path) {
  try { const { dev, ino } = statSync(path, { bigint: true }); return `${dev}|${ino}`; } catch { return null; }
}

function linkToRealData(dir, folders) {
  const entries = entriesOf(dir);
  if (!entries.length) return null;
  const real = new Set(folders.flatMap(entriesOf).map(identityOf).filter(Boolean));
  return entries.find((path) => real.has(identityOf(path))) ?? null;
}

function realDataBehind(dir, folders) {
  const target = canonicalPath(dir);
  if (folders.some((folder) => canonicalPath(folder) === target)) return { link: null };
  const link = linkToRealData(dir, folders);
  return link && { link };
}

const verdicts = new Map();
function verdictOn(dir, { anew = false } = {}) {
  if (!Object.hasOwn(REFUSED_COPIES, codeCopy().kind)) return null;
  const folders = realDataFolders();
  const asked = [resolve(dir), ...folders].join('\0');
  if (anew || !verdicts.has(asked)) verdicts.set(asked, realDataBehind(dir, folders));
  return verdicts.get(asked);
}

export const realDataRefused = (dir, options) => verdictOn(dir, options) !== null;

export function refuseRealData(dir, options) {
  const found = verdictOn(dir, options);
  if (!found) return;
  const { kind, root } = codeCopy();
  const [where, wayOut] = found.link ? [`through the link ${found.link}`, 'Remove the link, or set'] : [`in ${dir}`, 'Set'];
  const err = new Error(`This copy of Worca is ${REFUSED_COPIES[kind]} (${root}), so it may not open your real data ${where}. ${wayOut} HOME, WORCA_HOME and WORCA_SETTINGS_FILE to a throwaway folder.`);
  err.code = 'REAL_DATA_REFUSED';
  throw err;
}

export function refuseRealHomeWrite(file) {
  refuseRealData(dirname(file));
  if (!homeGuarded()) return;
  const target = canonicalPath(file);
  if (!realHomes().some((home) => isInside(target, canonicalPath(join(home, '.worca-cc'))))) return;
  const err = new Error(`settings write refused under the node:test runner: ${file} is in the real home; call useTempHome(after) from test/helpers/temp-home.mjs (or point HOME at a temp folder)`);
  err.code = 'SETTINGS_REAL_HOME';
  throw err;
}

export function getWorcaRoot() {
  return rootNamedIn(settingsFile());
}

export function worcaHome() {
  const env = process.env.WORCA_HOME;
  if (!(env && env.trim()) && homeGuarded()) {
    throw new Error(
      'worcaHome(): WORCA_HOME is unset under the node:test runner; ' +
      'tests must never touch the real ~/.worca-cc (use test/helpers/temp-home.mjs#useTempHome)'
    );
  }
  const base = env && env.trim() ? env : (getWorcaRoot() || defaultRoot());
  const dir = join(resolve(base), '.worca-cc');
  refuseRealData(dir);
  return dir;
}
