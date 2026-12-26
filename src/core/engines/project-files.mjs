import { mkdirSync, readFileSync, writeFileSync, rmSync, chmodSync, existsSync, readdirSync, realpathSync, statSync, lstatSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { basename, join, dirname, resolve, sep } from 'node:path';
import { writeFileAtomicSync } from '../fs-atomic.mjs';
import { inRealFolderSync } from '../real-folder.mjs';
import { entryId, trustedAbove } from '../mount-folder.mjs';
import { appendRegularFileSync, readRegularTextSync } from '../regular-file.mjs';
import { worcaHome } from '../projects.mjs';
import { agentIdentity } from '../agent-user.mjs';
import { SYNC_GIT_LIMIT, gitAvailable } from '../git-available.mjs';
import { guardedGitEnvSync } from '../git-guard.mjs';
import { isNull } from '../git-pointer.mjs';

const ENGINES = Object.freeze({
  cursor: Object.freeze({ dir: '.cursor', files: Object.freeze(['.cursor/cli.json', '.cursor/mcp.json']), label: 'Cursor' }),
  gemini: Object.freeze({ dir: '.agents', files: Object.freeze(['.agents/mcp_config.json']), label: 'Antigravity (AGY)' }),
});

export const ENGINE_PROJECT_FILES = Object.freeze(Object.fromEntries(Object.entries(ENGINES).map(([k, v]) => [k, v.files])));
export const ALL_PROJECT_FILES = Object.freeze(Object.values(ENGINE_PROJECT_FILES).flat());

const engineOf = (name) => {
  const e = ENGINES[name];
  if (!e) throw new Error(`no project files for engine "${name}"`);
  return e;
};
const engineOfFile = (rel) => Object.keys(ENGINES).find((k) => ENGINES[k].files.includes(rel)) ?? null;

const git = (cwd, args) => { if (!gitAvailable()) return null; try { return execFileSync('git', args, { ...SYNC_GIT_LIMIT, cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: guardedGitEnvSync(cwd) }).trim(); } catch { return null; } };
const excludeNote = (engine) => `# worca: ${engineOf(engine).label} engine config written into run checkouts (engines/project-files.mjs)`;
const gitAbove = (dir) => { for (let d = resolve(dir); ; d = dirname(d)) { if (existsSync(join(d, '.git'))) return true; if (dirname(d) === d) return false; } };
export const excludeLine = (prefix, rel) => `/${`${prefix}${rel}`.replace(/[\\[\]*?!#]/g, '\\$&')}`;

export function gitExcludeFile(cwd) {
  const file = git(cwd, ['rev-parse', '--git-path', 'info/exclude']);
  return file ? resolve(cwd, file) : null;
}

export function appendGitExclude(cwd, file, text) {
  if (!agentIdentity()) {
    mkdirSync(dirname(file), { recursive: true });
    if (!isNull(statSync(file, { throwIfNoEntry: false }))) appendRegularFileSync(file, text, { follow: true });
    return;
  }
  const common = git(cwd, ['rev-parse', '--git-common-dir']);
  if (!common) throw new Error(`cannot find the git folder around ${cwd}`);
  const root = realpathSync(resolve(cwd, common));
  let at = join(root, 'info', basename(file));
  try { at = realpathSync(file); } catch (err) { if (err?.code !== 'ENOENT') throw err; }
  if (!at.startsWith(root + sep)) throw new Error(`${file} leads out of the repository's git folder`);
  inRealFolderSync(root, dirname(at), (to) => appendRegularFileSync(to(basename(at)), text));
}

const sha = (t) => createHash('sha256').update(t).digest('hex');
const ownedDir = (engine) => join(worcaHome(), 'engines', engine, 'owned');
const ownedEntry = (engine, abs) => join(ownedDir(engine), `${sha(resolve(abs)).slice(0, 32)}.json`);
const LEDGER_PRUNE_AGE_MS = 3_600_000;

export function projectFileOwned(engine, abs) {
  let text;
  try { text = readRegularTextSync(abs, { follow: true }); }
  catch (err) { return err?.code === 'ENOENT' && !lstatSync(abs, { throwIfNoEntry: false }); }
  try { return JSON.parse(readFileSync(ownedEntry(engine, abs), 'utf8')).sha256 === sha(text); } catch { return false; }
}

export function worcaOwnsProjectFile(cwd, rel) {
  const engine = engineOfFile(rel);
  return engine ? projectFileOwned(engine, join(cwd, rel)) : false;
}
export const removableEntry = (base, entry) => entry?.kind !== 'engineConfig' || worcaOwnsProjectFile(base, entry.path);

const stands = (p) => { try { return !!lstatSync(p, { throwIfNoEntry: false }); } catch { return false; } };
const notFromHere = (r) => /is beyond a symbolic link|is in submodule/i.test(r.stderr);

export async function projectFileState(run, dir) {
  const state = { owned: [], forced: [] };
  if (!dir) return state;
  const present = ALL_PROJECT_FILES.filter((p) => stands(join(dir, p)));
  for (const p of present) if (worcaOwnsProjectFile(dir, p)) state.owned.push(p);
  let foreign = present.filter((p) => !state.owned.includes(p));
  if (!foreign.length) return state;
  const pre = await run(['rev-parse', '--show-prefix']);
  if (!pre.ok) return { ...state, unsure: pre };
  const ex = await run(['rev-parse', '--git-path', 'info/exclude']);
  if (!ex.ok || !ex.stdout.trim()) return { ...state, unsure: { ...ex, ok: false } };
  const indexed = await run(['ls-files', '-z', '--', ...foreign.map((p) => `:(icase)${p}`)]);
  if (!indexed.ok) return { ...state, unsure: indexed };
  const inIndex = new Set(indexed.stdout.split('\0').filter(Boolean).map((p) => entryId(join(dir, p))));
  foreign = foreign.filter((p) => !inIndex.has(entryId(join(dir, p))));
  const prefix = pre.stdout.trim();
  const exclude = resolve(dir, ex.stdout.trim());

  // Why: Not --show-toplevel: it gives the real path, and behind a link an agent's file is never committed.
  const top = resolve(dir, ...prefix.split('/').filter(Boolean).map(() => '..'));
  for (const path of foreign) {
    const r = await run(['-c', 'core.quotePath=false', 'check-ignore', '-v', '--no-index', '--', path]);
    if (r.code === 1 || notFromHere(r)) continue;
    if (r.code !== 0) return { ...state, unsure: r };
    const left = r.stdout.trimEnd().split('\t')[0];
    const line = excludeLine(prefix, path);
    if (!left.endsWith(`:${line}`)) continue;
    const source = left.slice(0, -(line.length + 1)).replace(/:\d+$/, '').replace(/^"(.*)"$/, '$1');
    // Why: The project's own .gitignore can hold this very line: a file the user keeps out would be committed.
    if (resolve(top, source) === exclude) state.forced.push(path);
  }
  return state;
}

export async function forceStage(run, paths, skipped = () => {}) {
  for (const p of paths) {
    let r = await run(['add', '-f', '--', p]);
    if (/sparse-checkout/.test(r.stderr)) r = await run(['add', '-f', '--sparse', '--', p]);
    if (!r.ok && !notFromHere(r)) return r;
    if (!r.ok) skipped(r);
  }
  return null;
}

function recordOwned(engine, abs, text) {
  const dir = ownedDir(engine);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const now = Date.now();
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    // Why: Another process can remove an entry, and a crash can leave half of one: neither may stop a spawn.
    try { if (now - statSync(p).mtimeMs > LEDGER_PRUNE_AGE_MS && !existsSync(JSON.parse(readFileSync(p, 'utf8')).path)) rmSync(p, { force: true }); }
    catch {}
  }
  writeFileSync(ownedEntry(engine, abs), JSON.stringify({ path: resolve(abs), sha256: sha(text) }), { mode: 0o600 });
}
const forgetOwned = (engine, abs) => rmSync(ownedEntry(engine, abs), { force: true });
const dropFile = (cwd, abs) => { if (existsSync(dirname(abs))) inRealFolderSync(trustedAbove(cwd), dirname(resolve(abs)), (at) => rmSync(at(basename(abs)), { recursive: true, force: true }), { create: false }); };

function indexedAt(cwd, rels, label, useGit) {
  const inside = useGit ? git(cwd, ['rev-parse', '--is-inside-work-tree']) : null;
  if (useGit && inside === null && gitAvailable() && gitAbove(cwd)) throw new Error(`git cannot read the repository around ${cwd}; worca will not write ${label}'s config blind`);
  if (inside !== 'true') return null;
  const names = (...args) => {
    const out = git(cwd, [...args, '--', ...rels.map((rel) => `:(icase)${rel}`)]);
    if (out === null) throw new Error(`cannot tell whether the checkout tracks ${rels.join(' or ')}; worca will not write ${label}'s config blind`);
    return out.split('\0').filter(Boolean);
  };
  const all = names('ls-files', '-z');
  if (!all.length) return { tracked: [], promised: [] };
  const none = git(cwd, ['hash-object', '-t', 'tree', '--stdin']) ?? '';
  const tracked = names('diff', '--cached', '--name-only', '--no-renames', '--relative', '--ita-invisible-in-index', '-z', none);
  return { tracked, promised: all.filter((p) => !tracked.includes(p)) };
}

export function writeProjectFiles(engine, cwd, files, { git: useGit = true } = {}) {
  const { dir, files: known, label } = engineOf(engine);
  const entries = Object.entries(files);
  for (const [rel] of entries) if (!known.includes(rel)) throw new Error(`${rel} is not a ${label} project file`);
  let linked = false;
  try { linked = lstatSync(join(cwd, dir)).isSymbolicLink(); } catch {}
  const stale = linked ? [] : known.filter((rel) => !(rel in files) && existsSync(join(cwd, rel)));
  for (const rel of stale) {
    const abs = join(cwd, rel);
    if (projectFileOwned(engine, abs)) { dropFile(cwd, abs); forgetOwned(engine, abs); }
  }
  if (!entries.length) return;
  if (linked) throw new Error(`${join(cwd, dir)} is a symlink; worca will not write ${label}'s config through it (it may point outside the checkout)`);
  const rels = entries.map(([rel]) => rel);
  const indexed = indexedAt(cwd, rels, label, useGit);
  const { tracked, promised } = indexed ?? { tracked: [], promised: [] };
  if (tracked.length) throw new Error(`the checkout tracks ${tracked[0]}; worca cannot add its ${label} config without changing your file (if an agent added it during this run, \`git rm -f ${tracked[0]}\` in ${cwd} takes it out again)`);
  const foreign = rels.filter((rel) => !projectFileOwned(engine, join(cwd, rel)));
  if (foreign.length) throw new Error(`${foreign.join(' and ')} already exists in ${cwd} and worca did not write it; worca will not overwrite it (move it away to run this on ${label})`);
  if (indexed) {
    const prefix = git(cwd, ['rev-parse', '--show-prefix']);
    if (prefix === null) throw new Error(`git gave no answer in ${cwd}; worca will not write ${label}'s config where git would stage it`);
    const exclude = gitExcludeFile(cwd);
    if (!exclude) throw new Error(`cannot find the repository's info/exclude around ${cwd}; worca will not write ${label}'s config where git would stage it`);
    let cur = '';
    try { cur = readRegularTextSync(exclude, { follow: true }); } catch {}
    const have = new Set(cur.split('\n'));
    const want = rels.map((rel) => excludeLine(prefix, rel)).filter((l) => !have.has(l));
    if (want.length) {
      const note = excludeNote(engine);
      try { appendGitExclude(cwd, exclude, `${cur && !cur.endsWith('\n') ? '\n' : ''}${have.has(note) ? '' : `${note}\n`}${want.join('\n')}\n`); }
      catch (err) { throw new Error(`worca will not write ${label}'s config where git would stage it: ${err.message}. Add ${want.join(' and ')} to ${exclude} yourself to run this on ${label}`); }
    }
    // Why: Not checked: another step's git may hold the index, and the next staging takes these out anyway.
    if (promised.length) git(cwd, ['rm', '--cached', '-q', '--ignore-unmatch', '--', ...promised.map((p) => `:(literal)${p}`)]);
  }
  for (const [rel, text] of entries) {
    const file = join(cwd, rel);
    let cur = null;
    try { cur = readRegularTextSync(file, { follow: true }); } catch {}
    if (cur === text) continue;
    const made = !existsSync(dirname(file));
    // Why: Ledger first: a crash after the file alone would leave worca's config looking like the agent's work.
    recordOwned(engine, file, text);
    try {
      inRealFolderSync(trustedAbove(cwd), dirname(resolve(file)), (at) => {
        // Why: Under a strict umask an agent user could not enter the folder and would run without the deny rules.
        // Why: An agent that runs as another OS user cannot read its rules here when the server's umask is strict.
        if (made) chmodSync(at('.'), 0o755);
        writeFileAtomicSync(at(basename(file)), text, { mode: 0o644 });
      });
    } catch (err) {
      if (cur === null) forgetOwned(engine, file); else recordOwned(engine, file, cur);
      throw err;
    }
  }
}

export function restoreProjectFiles(engine, cwd, files, opts = {}) {
  const { dir, label } = engineOf(engine);
  const changed = Object.entries(files).filter(([rel, text]) => {
    try { return readRegularTextSync(join(cwd, rel)) !== text; } catch { return true; }
  }).map(([rel]) => rel);
  if (!changed.length) return changed;
  let linked = false;
  try { linked = lstatSync(join(cwd, dir)).isSymbolicLink(); } catch {}
  if (linked) throw new Error(`${join(cwd, dir)} became a symlink; worca will not restore ${label}'s config through it`);
  const theirs = (indexedAt(cwd, changed, label, opts.git ?? true)?.tracked ?? []).map((p) => `${p.toLowerCase()}/`);
  for (const rel of changed) if (!theirs.some((p) => p.startsWith(`${rel}/`))) { const abs = join(cwd, rel); dropFile(cwd, abs); forgetOwned(engine, abs); }
  writeProjectFiles(engine, cwd, files, opts);
  return changed;
}
