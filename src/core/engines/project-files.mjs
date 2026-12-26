// src/core/engines/project-files.mjs
// The config files an engine reads from its cwd and worca writes into a run checkout per spawn (Cursor's
// `.cursor/cli.json` and `.cursor/mcp.json`, Gemini CLI's `.gemini/settings.json`): the writer, the ownership ledger
// that says which of those files is worca's, and the info/exclude line that keeps them out of every commit and diff.
// The harness (run-harness.mjs _registerEngineConfig, _injectedFor, _engineConfigState) reads ALL_PROJECT_FILES and
// worcaOwnsProjectFile, so a file an earlier segment of a run wrote on another engine is still cleaned up.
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

/** Per engine: the dir its files sit in, the files (relative to the cwd), and its display name. */
const ENGINES = Object.freeze({
  cursor: Object.freeze({ dir: '.cursor', files: Object.freeze(['.cursor/cli.json', '.cursor/mcp.json']), label: 'Cursor' }),
  gemini: Object.freeze({ dir: '.agents', files: Object.freeze(['.agents/mcp_config.json']), label: 'Antigravity (AGY)' }),
});

/** The project files each engine reads from its cwd and worca may write there, relative to it. */
export const ENGINE_PROJECT_FILES = Object.freeze(Object.fromEntries(Object.entries(ENGINES).map(([k, v]) => [k, v.files])));
/** Every engine's project files (the harness cleans any of them up, whatever the run's engine is now). */
export const ALL_PROJECT_FILES = Object.freeze(Object.values(ENGINE_PROJECT_FILES).flat());

const engineOf = (name) => {
  const e = ENGINES[name];
  if (!e) throw new Error(`no project files for engine "${name}"`);
  return e;
};
/** The engine whose project file `rel` is, or null. */
const engineOfFile = (rel) => Object.keys(ENGINES).find((k) => ENGINES[k].files.includes(rel)) ?? null;

const git = (cwd, args) => { if (!gitAvailable()) return null; try { return execFileSync('git', args, { ...SYNC_GIT_LIMIT, cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: guardedGitEnvSync(cwd) }).trim(); } catch { return null; } };
const excludeNote = (engine) => `# worca: ${engineOf(engine).label} engine config written into run checkouts (engines/project-files.mjs)`;
/** Whether `dir` or a parent holds a `.git` (so a failed `git rev-parse` is a git failure, not "no repository"). */
const gitAbove = (dir) => { for (let d = resolve(dir); ; d = dirname(d)) { if (existsSync(join(d, '.git'))) return true; if (dirname(d) === d) return false; } };
/** The info/exclude line for `rel` under the cwd's work-tree prefix: anchored, with gitignore glob characters escaped. */
export const excludeLine = (prefix, rel) => `/${`${prefix}${rel}`.replace(/[\\[\]*?!#]/g, '\\$&')}`;

/** The repository's own info/exclude, as git names it for `cwd`; null when git names none. */
export function gitExcludeFile(cwd) {
  const file = git(cwd, ['rev-parse', '--git-path', 'info/exclude']);
  return file ? resolve(cwd, file) : null;
}

/**
 * Adds `text` to the end of `file` (gitExcludeFile's answer), its folder made where missing. A link there is the person's
 * own (one exclude file for all their repositories) and is followed, as git does; the null device takes no line. Where
 * agents run as another OS user, one of them can have put it there and worca writes as the server's user: it counts only
 * while it stays inside the repository's git folder. A pipe is never waited on. Throws for anything else.
 */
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
  try { at = realpathSync(file); } catch (err) { if (err?.code !== 'ENOENT') throw err; }   // none yet; a link that leads nowhere is refused below
  if (!at.startsWith(root + sep)) throw new Error(`${file} leads out of the repository's git folder`);
  inRealFolderSync(root, dirname(at), (to) => appendRegularFileSync(to(basename(at)), text));
}

// ── ownership: worca touches only an engine file it wrote ───────────────────
// "Untracked" is not "worca's": outside git it is every file (the model test's cwd may be $HOME, holding the user's
// ~/.cursor/mcp.json or ~/.gemini/settings.json), and an agent may write such a file as the task's deliverable. The
// ledger maps a file's absolute path to the sha256 of what worca last wrote there, one folder per engine. Paths are
// compared as `resolve()`d strings: the adapter and the harness both join the same run cwd string.
const sha = (t) => createHash('sha256').update(t).digest('hex');
const ownedDir = (engine) => join(worcaHome(), 'engines', engine, 'owned');
const ownedEntry = (engine, abs) => join(ownedDir(engine), `${sha(resolve(abs)).slice(0, 32)}.json`);
const LEDGER_PRUNE_AGE_MS = 3_600_000;

/** True when `abs` is absent (nothing to protect; a link that leads nowhere is not absent) or holds exactly what worca
 *  last wrote there for `engine`. */
export function projectFileOwned(engine, abs) {
  let text;
  try { text = readRegularTextSync(abs, { follow: true }); }
  catch (err) { return err?.code === 'ENOENT' && !lstatSync(abs, { throwIfNoEntry: false }); }
  try { return JSON.parse(readFileSync(ownedEntry(engine, abs), 'utf8')).sha256 === sha(text); } catch { return false; }
}

/** projectFileOwned for whichever engine `rel` (a path relative to `cwd`) belongs to; false for any other path. */
export function worcaOwnsProjectFile(cwd, rel) {
  const engine = engineOfFile(rel);
  return engine ? projectFileOwned(engine, join(cwd, rel)) : false;
}
/** Whether worca may remove the injected `entry` (run.json injectedPaths) from the checkout `base`: an `engineConfig` one
 *  only while it is worca's. An agent may write .cursor/mcp.json as part of the task, and that file stays. */
export const removableEntry = (base, entry) => entry?.kind !== 'engineConfig' || worcaOwnsProjectFile(base, entry.path);

/** Whether something is at `p`; a link that leads nowhere is, as in projectFileOwned. */
const stands = (p) => { try { return !!lstatSync(p, { throwIfNoEntry: false }); } catch { return false; } };
/** Whether git failed only because the path lies behind a link or in another repository: it never takes that one from here. */
const notFromHere = (r) => /is beyond a symbolic link|is in submodule/i.test(r.stderr);

/**
 * The engine project files (ALL_PROJECT_FILES) present in checkout `dir`, split for the commit and the diffs. owned: worca
 * wrote them (worcaOwnsProjectFile) — kept out (info/exclude hides them; callers also unstage them). forced: worca did not
 * write them, the index does not hold them, and ONLY worca's own info/exclude line ignores them — an agent's deliverable,
 * force-staged, and work nobody committed yet. unsure: git's failed answer, where it did not say which of the two a file is: a
 * caller that would remove the checkout keeps it. Looks at the checkout, not at injectedPaths: the exclude line sits in the
 * shared common-dir file and outlives the run that wrote it, so a later run on any engine needs this too. No such file: no git
 * command at all.
 * @param {(args:string[]) => Promise<{ok:boolean, code:number, stdout:string, stderr:string}>} run  git in `dir`
 * @returns {Promise<{owned:string[], forced:string[], unsure?:object}>}
 */
export async function projectFileState(run, dir) {
  const state = { owned: [], forced: [] };
  if (!dir) return state;
  const present = ALL_PROJECT_FILES.filter((p) => stands(join(dir, p)));
  for (const p of present) if (worcaOwnsProjectFile(dir, p)) state.owned.push(p);
  let foreign = present.filter((p) => !state.owned.includes(p));
  if (!foreign.length) return state;
  const pre = await run(['rev-parse', '--show-prefix']);
  if (!pre.ok) return { ...state, unsure: pre };                     // or not a work tree (a workspace run root)
  const ex = await run(['rev-parse', '--git-path', 'info/exclude']);
  if (!ex.ok || !ex.stdout.trim()) return { ...state, unsure: { ...ex, ok: false } };
  // An index entry (tracked, or intent-to-add from an earlier _stageWorkingTree) is never hidden by an ignore rule:
  // add -A stages its changes. Forcing it would make liveDiff list an unchanged tracked file as added. Nor is one that the
  // index has in other letter case, where the disk holds both names as one file.
  const indexed = await run(['ls-files', '-z', '--', ...foreign.map((p) => `:(icase)${p}`)]);
  if (!indexed.ok) return { ...state, unsure: indexed };
  const inIndex = new Set(indexed.stdout.split('\0').filter(Boolean).map((p) => entryId(join(dir, p))));
  foreign = foreign.filter((p) => !inIndex.has(entryId(join(dir, p))));
  const prefix = pre.stdout.trim();
  const exclude = resolve(dir, ex.stdout.trim());                    // --git-path is relative to the cwd
  // Why: Not --show-toplevel: it gives the real path, and behind a link an agent's file is never committed.
  const top = resolve(dir, ...prefix.split('/').filter(Boolean).map(() => '..'));
  for (const path of foreign) {
    const r = await run(['-c', 'core.quotePath=false', 'check-ignore', '-v', '--no-index', '--', path]);
    if (r.code === 1 || notFromHere(r)) continue;                    // 1: not ignored (add -A stages it)
    if (r.code !== 0) return { ...state, unsure: r };
    const left = r.stdout.trimEnd().split('\t')[0];                  // <source>:<line no>:<pattern>
    const line = excludeLine(prefix, path);
    if (!left.endsWith(`:${line}`)) continue;                        // another pattern decides: the user's
    const source = left.slice(0, -(line.length + 1)).replace(/:\d+$/, '').replace(/^"(.*)"$/, '$1');
    // Why: The project's own .gitignore can hold this very line: a file the user keeps out would be committed.
    if (resolve(top, source) === exclude) state.forced.push(path);   // worca's file, not a global excludesFile
  }
  return state;
}

/** Stages `paths` (projectFileState `forced`) past the ignore rules, through `run`. `skipped` gets git's answer for one that it
 *  never takes from here. @returns {Promise<object|null>} git's failed answer for the first of the others that it did not take */
export async function forceStage(run, paths, skipped = () => {}) {
  for (const p of paths) {
    let r = await run(['add', '-f', '--', p]);
    if (/sparse-checkout/.test(r.stderr)) r = await run(['add', '-f', '--sparse', '--', p]);   // it lies outside of that
    if (!r.ok && !notFromHere(r)) return r;
    if (!r.ok) skipped(r);
  }
  return null;
}

/** Record `text` as worca's content of `abs` (BEFORE the file is written: a crash in between leaves an absent file,
 *  which is writable, never an unowned one). Entries over an hour old whose file is gone are dropped. */
function recordOwned(engine, abs, text) {
  const dir = ownedDir(engine);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const now = Date.now();
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    // Why: Another process can remove an entry, and a crash can leave half of one: neither may stop a spawn.
    try { if (now - statSync(p).mtimeMs > LEDGER_PRUNE_AGE_MS && !existsSync(JSON.parse(readFileSync(p, 'utf8')).path)) rmSync(p, { force: true }); }
    catch { /* a half-written or vanished entry: leave it to the next prune */ }
  }
  writeFileSync(ownedEntry(engine, abs), JSON.stringify({ path: resolve(abs), sha256: sha(text) }), { mode: 0o600 });
}
const forgetOwned = (engine, abs) => rmSync(ownedEntry(engine, abs), { force: true });
/** Removes what stands at `abs` (a folder an agent put there too), never through a link in the engine dir's or the cwd's place. */
const dropFile = (cwd, abs) => { if (existsSync(dirname(abs))) inRealFolderSync(trustedAbove(cwd), dirname(resolve(abs)), (at) => rmSync(at(basename(abs)), { recursive: true, force: true }), { create: false }); };

/**
 * What the index of `cwd`'s checkout holds at `rels`, or below one that is a folder there, as git spells it and in any
 * letter case. `tracked`: the project's own files, never written or removed. `promised`: intent-to-add entries, which hold
 * no file: the harness makes them of whatever an agent left behind when any step ends (_stageWorkingTree), worca's own
 * file edited by a step that still runs too. Null when `cwd` is in no work tree (`useGit` false, a non-git run's copy: no
 * git call). Throws when git gives no answer.
 */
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
  // Against the empty tree git lists each file the index holds, and leaves out what is only promised.
  const none = git(cwd, ['hash-object', '-t', 'tree', '--stdin']) ?? '';   // '' is no tree: the next call fails
  const tracked = names('diff', '--cached', '--name-only', '--no-renames', '--relative', '--ita-invisible-in-index', '-z', none);
  return { tracked, promised: all.filter((p) => !tracked.includes(p)) };
}

/**
 * Make `cwd`'s project files of `engine` (ENGINE_PROJECT_FILES) match `files` ({'.cursor/cli.json': text, …}).
 * - Each file given is written. A path the checkout TRACKS is never written (throws: the file would change in the
 *   deliverable). A path holding a file worca did not write (projectFileOwned false) is never overwritten (throws).
 * - Each file not given is removed when worca wrote it (an earlier spawn's rules or servers must not reach a later
 *   node). A file worca did not write is left alone.
 * - Inside a git work tree each written path gets an info/exclude line, and an intent-to-add entry of it goes, so neither
 *   an agent's own `git add -A` nor worca's commit and diffs stage it (run-harness.mjs _engineConfigState also unstages
 *   it). The harness's §8.8 entry (_registerEngineConfig, filtered by worcaOwnsProjectFile in _injectedFor) removes it at
 *   teardown.
 * - Mode 0644 (and 0755 for an engine dir worca creates): the files hold only env references, never a secret value,
 *   and an agent-user spawn (asAgent) runs under another uid that must read them.
 * - An engine dir that is a symlink is never written or removed through: the link may point anywhere, the user's
 *   home config included, and every check above would pass on the far side of it (throws when files are given).
 * - Atomic per file, idempotent. A failed write leaves the ledger on the file's previous content and no temp file.
 * The exclude line is `/<cwd's prefix in the work tree><rel>`, from `git rev-parse --show-prefix`: never computed from
 * absolute paths, which differ by realpath on macOS (/var → /private/var).
 */
export function writeProjectFiles(engine, cwd, files, { git: useGit = true } = {}) {
  const { dir, files: known, label } = engineOf(engine);
  const entries = Object.entries(files);
  for (const [rel] of entries) if (!known.includes(rel)) throw new Error(`${rel} is not a ${label} project file`);
  let linked = false;
  try { linked = lstatSync(join(cwd, dir)).isSymbolicLink(); } catch { /* absent */ }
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
    // The exclude line is what keeps these files out of every `git add -A` (the harness's commit included: it uses no
    // exclude pathspec for them, because git refuses one that names an ignored path). No line, no write; only a person who linked the file to the null device goes without one.
    if (!exclude) throw new Error(`cannot find the repository's info/exclude around ${cwd}; worca will not write ${label}'s config where git would stage it`);
    let cur = '';
    try { cur = readRegularTextSync(exclude, { follow: true }); } catch { /* none yet, or none worca may read: the append below says so */ }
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
    try { cur = readRegularTextSync(file, { follow: true }); } catch { /* new */ }
    if (cur === text) continue;                // owned and unchanged (projectFileOwned passed above)
    const made = !existsSync(dirname(file));
    // Why: Ledger first: a crash after the file alone would leave worca's config looking like the agent's work.
    recordOwned(engine, file, text);
    try {
      inRealFolderSync(trustedAbove(cwd), dirname(resolve(file)), (at) => {
        // Why: Under a strict umask an agent user could not enter the folder and would run without the deny rules.
        // Why: An agent that runs as another OS user cannot read its rules here when the server's umask is strict.
        if (made) chmodSync(at('.'), 0o755);   // only a dir worca created
        writeFileAtomicSync(at(basename(file)), text, { mode: 0o644 });
      });
    } catch (err) {
      if (cur === null) forgetOwned(engine, file); else recordOwned(engine, file, cur);   // the file still holds worca's old content
      throw err;
    }
  }
}

/**
 * After a spawn: put back each of `files`, as writeProjectFiles wrote them, that no longer holds worca's text (G14). The
 * engine reads them from the checkout the agent writes, so an agent can loosen the rules they carry, and what it
 * changed must not reach the next spawn or a resume: a changed file, or one replaced by a symlink or a folder, is
 * unlinked (never followed) and written again; a deleted one is written again. Returns the paths it put back. An
 * engine dir that became a symlink is not written through: it throws, and the next spawn refuses. So it does for a path
 * the checkout tracks by now (git merges the project's own file over worca's, which it ignores): that file stays as it
 * is, and the changed ones beside it are gone. Where git gives no answer nobody knows whose they are, and all stay.
 */
export function restoreProjectFiles(engine, cwd, files, opts = {}) {
  const { dir, label } = engineOf(engine);
  const changed = Object.entries(files).filter(([rel, text]) => {
    try { return readRegularTextSync(join(cwd, rel)) !== text; } catch { return true; }
  }).map(([rel]) => rel);
  if (!changed.length) return changed;
  let linked = false;
  try { linked = lstatSync(join(cwd, dir)).isSymbolicLink(); } catch { /* absent: written again below */ }
  if (linked) throw new Error(`${join(cwd, dir)} became a symlink; worca will not restore ${label}'s config through it`);
  const theirs = (indexedAt(cwd, changed, label, opts.git ?? true)?.tracked ?? []).map((p) => `${p.toLowerCase()}/`);
  for (const rel of changed) if (!theirs.some((p) => p.startsWith(`${rel}/`))) { const abs = join(cwd, rel); dropFile(cwd, abs); forgetOwned(engine, abs); }
  writeProjectFiles(engine, cwd, files, opts);
  return changed;
}
