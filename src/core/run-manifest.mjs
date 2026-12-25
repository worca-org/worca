// src/core/run-manifest.mjs
// The per-run manifest (`<runRoot>/run.json`) plus the small set of fs-only
// helpers every run-root consumer needs: the §8.13 removal guard, the §8.11 stray
// scan, the §8.20 modified-mount rescue, and the §5.2 durability copy.
//
// LEAF MODULE by design: node builtins, fs-atomic.mjs, fs-scope.mjs, json-file.mjs, keyed-queue.mjs, regular-file.mjs,
// real-folder.mjs, mount-folder.mjs and shared/error-text.mjs (leaves themselves) only. worktree.mjs (sweepRunRoots),
// orchestrator.mjs (_teardownRunRoot), and pipeline-delete.mjs all import it, so
// it must never reach back into the DB layer or the orchestrator.
//
// Phase 1 writes the MINIMAL manifest (pipelineId, runRootMode, isWorkspace,
// members[]) so the boot sweep and pipeline-delete have member real dirs from the
// very first detached run. Phase 3 EXTENDS the same file with injectedPaths,
// skillResolutions, renames, bytes, warnings, capabilities, and the teardown
// `retain` record — every read here is deliberately shape-tolerant so a manifest
// from either phase parses.

import { mkdir, rm, rmdir, readdir, lstat, readlink, stat, symlink } from 'node:fs/promises';
import { join, resolve, sep, basename, dirname } from 'node:path';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { writeFileAtomic } from './fs-atomic.mjs';
import { pathInside } from './fs-scope.mjs';
import { parseJsonOr } from './json-file.mjs';
import { createKeyedQueue } from './keyed-queue.mjs';
import { copyRegularFile, PASSES, readRegularBytes, readRegularText } from './regular-file.mjs';
import { copyTreeEntry, inRealFolder, mayBeThere, notThere, removeFolderTree, removeTreeEntry } from './real-folder.mjs';
import { mountFolder } from './mount-folder.mjs';
import { firstLine } from '../shared/error-text.mjs';

export const RUN_MANIFEST_FILE = 'run.json';
/** A real run.json is a few hundred KB at most; an agent can write the file, so a read has a bound. */
const RUN_MANIFEST_MAX_BYTES = 8 * 1024 * 1024;

/** Stable machine-readable reasons why a terminal run root must be retained. */
export const RETAIN_REASONS = Object.freeze({ COMMIT_FAILED: 'commit_failed', CHECKOUT: 'checkout', FOLDER_APPLY: 'folder-apply', WORK_COPY_FAILED: 'work_copy_failed',
  NOT_WRITTEN: 'not_written' });   // 07-3 C18.8: a run whose steps do not change the project left files changed anyway

/** Entries worca-cc itself owns at a run root. Anything else there is a STRAY (§8.11).
 *  `.cursor`, `.gemini`: a Cursor or Gemini CLI run's engine config at a workspace run root (engines/project-files.mjs,
 *  run-harness _registerEngineConfig). */
/** A run's own temp folder: agents' throwaway clones and test homes go here, and it never outlives the run. */
export const RUN_SCRATCH_DIR = '.scratch';   // hidden: an agent's own misplaced `scratch/` stays a rescued stray
export const RUN_ROOT_KNOWN_SET = new Set(['CLAUDE.md', 'mcp.json', RUN_MANIFEST_FILE, '.claude', '.cursor', '.gemini', '.agents', 'repos', 'work', RUN_SCRATCH_DIR]);

/** The scratch folder of a detached run, null without a run root. PURE. */
export function runScratchDir(runRoot) {
  return typeof runRoot === 'string' && runRoot ? join(runRoot, RUN_SCRATCH_DIR) : null;
}

/** Where Playwright puts its browser sockets in a run whose TMPDIR is the scratch folder. A socket path may be 103 bytes,
 *  and `<scratch>/pw-<hash>/<domain>/<hash>.sock` under a deep run root is longer ("Socket directory path is too long"),
 *  so the sockets stay in the server's own temp dir, in a folder per OS user as Playwright's default is. A value already set wins. */
export function playwrightSocketsDir(env = process.env) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'u';
  return typeof env.PWTEST_SOCKETS_DIR === 'string' && env.PWTEST_SOCKETS_DIR ? env.PWTEST_SOCKETS_DIR : join(tmpdir(), `worca-pw-${uid}`);
}

/** Removes a run's scratch folder, whatever else keeps the run root. Never through a link: a process that outlived its run
 *  can still write there. Never throws. */
export async function removeRunScratch(runRoot) {
  const dir = runScratchDir(runRoot);
  if (dir) await removeFolderTree(dirname(runRoot), dir).catch(() => {});
}

/** The merged MCP config a run passes via --mcp-config (run-context.mjs §5.5). */
export const RUN_MCP_FILE = 'mcp.json';
/** G22: the config can hold literal secrets (WORCA_MCP_SECRETS=warn), so it goes when the run is over, even from a
 *  run root that is kept (a retained checkout). A resume never reads it: the re-assembly writes it again. */
export async function removeRunMcpConfig(runRoot) {
  await rm(join(runRoot, RUN_MCP_FILE), { force: true });
}

// The V3 CLAUDE.md fallback's delimiter-fenced section (§4.1). The begin marker
// carries the pipelineId so two concurrent runs over the same real dir can never
// strip each other's block.
export const claudeMdFenceBegin = (pipelineId) => `<!-- worca-cc:context:begin ${pipelineId} -->`;
export const CLAUDE_MD_FENCE_END = '<!-- worca-cc:context:end -->';

/** Absolute path of a run root's manifest. */
export function runManifestPath(runRoot) {
  return join(runRoot, RUN_MANIFEST_FILE);
}

/**
 * Write (or overwrite) `<runRoot>/run.json`. Creates the run root when missing.
 * Atomic (fs-atomic.mjs), so a concurrent reader never sees a half-written
 * manifest, and a link an agent plants in its run root is never written through.
 * Never throws — a manifest is an optimization for the
 * sweeps, never a correctness dependency (they fall back to the DB columns).
 * @param {string} runRoot
 * @param {object} data
 * @returns {Promise<boolean>} true when the manifest landed
 */
export async function writeRunManifest(runRoot, data) {
  if (!runRoot) return false;
  try {
    await mkdir(runRoot, { recursive: true });
    await writeFileAtomic(runManifestPath(runRoot), JSON.stringify(data ?? {}, null, 2) + '\n');
    return true;
  } catch (err) {
    warnDropped('run.json write', runRoot, err);
    return false;
  }
}

// What already warned in this process. No caller checks the boolean these writers answer, yet run.json decides what a
// resume and the boot sweep remove and what Archive keeps: a lost write leaves one console line per kind until a
// restart, so a broken run root cannot flood the log.
const _manifestWarned = new Set();
function warnDropped(what, where, err) {
  try {
    if (_manifestWarned.has(what)) return;
    _manifestWarned.add(what);
    console.warn(`[run-manifest] ${what} dropped (${where}): ${firstLine(err, 200)}`);
  } catch { /* the warning itself failed: the write is still dropped, never thrown */ }
}

/** Forget which kinds already warned, so a test sees the first warning again. */
export function _resetManifestWarnsForTests() { _manifestWarned.clear(); }

/** P1 (P1b S17, P5 S8): the retain members whose checkout (`worktreeDir`) or copy (`copyDir`) still exists. A retain
 *  record is live only while one does; P3's work_copy_failed members (a `copyDir`) are honoured the same way. */
export function liveRetainMembers(retain) {
  const members = Array.isArray(retain?.members) ? retain.members : [];
  return members.filter((m) => (m?.worktreeDir && mayBeThere(m.worktreeDir)) || (m?.copyDir && mayBeThere(m.copyDir)));
}

/**
 * Read `<runRoot>/run.json`. Missing / unreadable / unparseable / non-object => null.
 * Shape-tolerant on purpose: Phase 1 writes a subset of the Phase 3 schema, and a
 * hand-written fixture is a legitimate input. An agent can write in its run root, so a link or a pipe planted there
 * reads as no manifest: updateRunManifest would else copy what the link points at into a file the agent can read.
 * `strict`: throws when it cannot be read only for now (PASSES), for a caller that removes what no manifest speaks for.
 * @param {string} runRoot
 * @param {{ strict?: boolean }} [o]
 * @returns {Promise<object|null>}
 */
export async function readRunManifest(runRoot, { strict = false } = {}) {
  if (!runRoot) return null;
  try {
    return parseJsonOr(await readRegularText(runManifestPath(runRoot), { maxBytes: RUN_MANIFEST_MAX_BYTES }), null, { accept: 'record' });
  } catch (err) {
    if (strict && PASSES.has(err?.code)) throw err;
    return null;
  }
}

// Every change of a manifest reads it and writes it whole, and a run changes its own from many places at once (parallel
// steps, an MCP server reporting its state, a warning), so the changes of one run root take turns.
const manifestQueue = createKeyedQueue();
const inTurn = (runRoot, fn) => (runRoot ? manifestQueue.run(resolve(runRoot), fn) : Promise.resolve(false));
/** The manifest a change starts from. undefined when it cannot be read for now: a write would drop all that it says. */
const manifestToChange = (runRoot) => readRunManifest(runRoot, { strict: true }).catch((err) => warnDropped('run.json change', runRoot, err));

/**
 * Merge `patch` into an existing manifest (or create one). Used by Phase 3's
 * assembly and by teardown when it appends warnings. Never throws.
 */
export function updateRunManifest(runRoot, patch) {
  return inTurn(runRoot, async () => {
    const cur = await manifestToChange(runRoot);
    return cur !== undefined && writeRunManifest(runRoot, { ...cur, ...patch });
  });
}

/**
 * Add `lines` to the manifest's warnings, each once: a line it already has is dropped. `patch` is merged in the same
 * write; a key given as `undefined` is removed. Nothing new and nothing to remove writes nothing, so a run that has no
 * manifest gets none for it. Never throws. It takes the same turns as updateRunManifest, so it must not call that.
 * @param {string} runRoot
 * @param {string[]} lines
 * @param {object} [patch]
 * @returns {Promise<boolean>} false when the write was needed and did not land
 */
export function appendRunManifestWarnings(runRoot, lines, patch = {}) {
  return inTurn(runRoot, async () => {
    const read = await manifestToChange(runRoot);
    if (read === undefined) return false;
    const cur = read || {};
    const had = Array.isArray(cur.warnings) ? cur.warnings : [];
    const fresh = [...new Set(lines)].filter((line) => !had.includes(line));
    const next = { ...cur, ...patch, ...(fresh.length ? { warnings: [...had, ...fresh] } : {}) };
    // As text: that is what stands in the file, and a key that is undefined is no part of it.
    return JSON.stringify(next) === JSON.stringify(cur) || writeRunManifest(runRoot, next);
  });
}

/**
 * §8.13 run-root removal safety. `rm -rf <runRoot>` is guarded by TWO assertions
 * everywhere it appears (_teardownRunRoot, sweepRunRoots, pipeline-delete): the
 * resolved path must live under `<worcaHome>/runs/`, and its basename must equal
 * the pipelineId. A guard failure REFUSES the removal and reports why — it never
 * throws into a teardown path.
 * @param {string} runRoot
 * @param {{worcaHome:string, pipelineId:string}} opts
 * @returns {Promise<{ok:boolean, removed:boolean, reason?:string}>}
 */
export async function rmGuarded(runRoot, { worcaHome, pipelineId } = {}) {
  if (!runRoot || !worcaHome || !pipelineId) {
    return { ok: false, removed: false, reason: 'runRoot, worcaHome and pipelineId are all required' };
  }
  const target = resolve(runRoot);
  const runsBase = resolve(join(worcaHome, 'runs'));
  if (!target.startsWith(runsBase + sep)) {
    return { ok: false, removed: false, reason: `refusing to remove ${target}: outside ${runsBase}${sep}` };
  }
  if (basename(target) !== pipelineId) {
    return { ok: false, removed: false, reason: `refusing to remove ${target}: basename !== pipelineId ${pipelineId}` };
  }
  try {
    // maxRetries: the run root holds git worktree checkouts; on Windows a dir
    // cannot be removed while git's index/packed-refs handle (or a virus scanner)
    // is still open, so a single rm EBUSY/EPERMs under load. Node backs off across
    // attempts (~cumulative seconds); POSIX takes the first try.
    await removeFolderTree(dirname(target), target);
    return { ok: true, removed: true };
  } catch (err) {
    return { ok: false, removed: false, reason: err?.message || String(err) };
  }
}

/** All file paths under `p`, relative to it, never inside a directory named in `skip`. A plain file yields ['']. [] when absent.
 *  Throws when a folder cannot be looked through. */
async function filesUnder(p, skip = RESCUE_SKIP_DIRS) {
  let st;
  try { st = await lstat(p); } catch (err) { if (notThere(err)) return []; throw err; }
  if (!st.isDirectory()) return [''];
  const out = [];
  const walk = async (rel) => {
    let entries;
    try { entries = await readdir(join(p, rel), { withFileTypes: true }); } catch (err) { if (notThere(err)) return; throw err; }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const child = rel ? join(rel, e.name) : e.name;
      if (e.isDirectory()) { if (!skip.has(e.name)) await walk(child); }
      else out.push(child);
    }
  };
  await walk('');
  return out;
}

async function readMaybe(p) {
  try { return await readRegularBytes(p); } catch { return null; }
}

/** Workflow tests 3b (final review E2): whether the mount's file `rel` still holds what Worca itself wrote there (a Pretend
 *  try's skill hooks strip records `e.worcaWrote`: forward-slash path → sha256 hex), so it is not an agent's edit. */
async function stillWorcas(e, mounted, rel) {
  const want = e.worcaWrote && typeof e.worcaWrote === 'object' ? e.worcaWrote[rel.split(sep).join('/')] : undefined;
  if (typeof want !== 'string') return false;
  const p = rel ? join(mounted, rel) : mounted;
  const st = await lstat(p).catch(() => null);
  const b = st && st.isFile() ? await readMaybe(p) : null;
  return !!b && createHash('sha256').update(b).digest('hex') === want;
}

// The modified-mount rescue copies what an agent changed, not the whole mount: a mounted skill can carry a
// node_modules and compiled binaries (one rescue copied 1.2 GB, perf audit §4.3). Dependency and VCS trees
// are never compared or copied, nor is a single file over the cap (named in the warning instead).
const RESCUE_SKIP_DIRS = new Set(['node_modules', '.git']);
const RESCUE_MAX_FILE_BYTES = 5 * 1024 * 1024;

/**
 * The files of the tree at `mounted` that differ from the tree at `source`: changed or added, relative
 * paths ('' for a plain file). Sizes first, bytes only when they match. A missing mount yields none
 * (nothing to rescue); a missing source yields every file (we cannot prove it unchanged).
 */
async function changedFiles(mounted, source) {
  const out = [];
  for (const rel of await filesUnder(mounted)) {
    const a = rel ? join(mounted, rel) : mounted;
    const b = rel ? join(source, rel) : source;
    // The source is asked for this one file, never listed: its record comes from run.json, which may name any folder. A
    // mount holds what a link in the source leads to (copySkill).
    const [la, lb] = await Promise.all([a, b].map((p) => readlink(p).catch(() => null)));
    if (la !== null) { if (la !== lb) out.push(rel); continue; }
    const [sa, sb] = await Promise.all([lstat(a).catch(() => null), source ? stat(b).catch(() => null) : null]);
    if (!sa?.isFile() || !sb?.isFile() || sa.size !== sb.size) { out.push(rel); continue; }
    const [x, y] = await Promise.all([readMaybe(a), readRegularBytes(b, { follow: true }).catch(() => null)]);
    if (!x || !y || !x.equals(y)) out.push(rel);
  }
  return out;
}

/** Extract the worca-cc-managed fenced block from `text`, or null when absent. */
export function extractClaudeMdFence(text, pipelineId) {
  const begin = claudeMdFenceBegin(pipelineId);
  const s = String(text ?? '');
  const i = s.indexOf(begin);
  if (i === -1) return null;
  const j = s.indexOf(CLAUDE_MD_FENCE_END, i + begin.length);
  if (j === -1) return null;
  return s.slice(i + begin.length, j).replace(/^\r?\n/, '').replace(/\r?\n$/, '');
}

/**
 * Strip the worca-cc-managed fenced block (begin..end inclusive) from `text`.
 * Returns the text unchanged when no complete fence is present.
 */
export function stripClaudeMdFence(text, pipelineId) {
  const begin = claudeMdFenceBegin(pipelineId);
  const s = String(text ?? '');
  const i = s.indexOf(begin);
  if (i === -1) return s;
  const j = s.indexOf(CLAUDE_MD_FENCE_END, i + begin.length);
  if (j === -1) return s;
  const before = s.slice(0, i).replace(/\n{2,}$/, '\n');
  const after = s.slice(j + CLAUDE_MD_FENCE_END.length).replace(/^\r?\n+/, '');
  return after ? `${before}${before && !before.endsWith('\n') ? '\n' : ''}${after}` : before;
}

/** The text of a regular file at `p`, a link the project keeps there followed; null when there is none. */
const textAt = (p) => readRegularText(p, { follow: true }).catch((err) => { if (PASSES.has(err?.code)) throw err; return null; });
const named = (list) => `${list.slice(0, 5).map((f) => `\`${f}\``).join(', ')}${list.length > 5 ? ` and ${list.length - 5} more` : ''}`;
/** What a warning says of a kept copy: where it is, or why there is none (a link an agent planted above it). */
const keptAt = (dest, refused) => (refused ? `not kept: ${refused}` : `rescued to \`${dest || '(no pipeline dir)'}\``);
/** Why nothing was kept: the folder that is no real folder is named, whatever else failed is only its first line. */
const whyNot = (err, dir) => (err?.code === 'ENOTDIR' ? `\`${dir}\` is not a real folder` : firstLine(err));

/**
 * §8.20 modified-mount rescue. Every injected entry of kind `skill` / `claudeMd` /
 * `claudeMdSection` is byte-compared against its recorded `source`; a changed or
 * added file means the agent edited a DISPOSABLE copy, so the changed and added files
 * (never node_modules/.git, never one over RESCUE_MAX_FILE_BYTES) are copied to
 * `<pipelineDir>/stray/<scope>/<path>` and named in a warning. `kind:'link'` (and
 * `mount:'symlink'`) entries are exempt: they are write-through by design.
 *
 * Read-only apart from the rescue copy, so it is safe to run FIRST in teardown and
 * again from the sweep. Never throws.
 *
 * @param {{baseDir:string, entries:Array<object>, pipelineDir:string|null, scope:string, pipelineId?:string}} args
 *   baseDir     the checkout (or run root) the entries were materialized into
 *   entries     injectedPaths[<scope>] — [{ path, source, kind, mount? }]
 *   pipelineDir the durable artifact dir; null skips the copy (warning still emitted)
 *   scope       projectKey, or 'runRoot'
 *   links       the links the project itself had on the way to its mounts (readMountLinks), from the run's branch record
 *   unsaved     gets what could not be looked at or copied for now (PASSES): it goes with the mount unless the caller keeps that
 * run.json is agent-writable (P3-D13), so an entry may name anything: a mount is reached through mountFolder only, never
 * past the checkout, and never through a link that is not the project's own.
 * @returns {Promise<string[]>} warnings (one per rescued entry)
 */
export async function rescueModifiedMounts({ baseDir, entries, pipelineDir, scope, pipelineId, links = null, unsaved = [] } = {}) {
  const warnings = [];
  if (!baseDir || !Array.isArray(entries) || !entries.length) return warnings;
  // The scope is a run.json key too: a rescue copy never lands outside <pipelineDir>/stray.
  if (pipelineDir && !pathInside(join(pipelineDir, 'stray'), join(pipelineDir, 'stray', scope || 'runRoot'), { strict: true, fold: process.platform === 'win32' })) return warnings;
  for (const e of entries) {
    const kind = e?.kind;
    if (!e?.path || kind === 'link' || e?.mount === 'symlink') continue;
    if (kind !== 'skill' && kind !== 'claudeMd' && kind !== 'claudeMdSection') continue;
    let folder = null;
    try {
      folder = await mountFolder(baseDir, e.path, { links });
      if (!folder) continue;
      const mounted = folder.at(basename(e.path));
      if (kind === 'claudeMdSection') {
        const live = extractClaudeMdFence(await textAt(mounted), pipelineId);
        if (live === null) continue;                                  // fence gone: nothing to compare
        const recorded = e.source ? await textAt(e.source) : null;
        if (recorded !== null && live.trim() === String(recorded).trim()) continue;
        const dest = pipelineDir ? join(pipelineDir, 'stray', scope || 'runRoot', e.path) : null;
        let refused = null;
        if (dest) {
          try { await inRealFolder(pipelineDir, dirname(dest), (d) => writeFileAtomic(d.at(basename(dest)), live + '\n')); }
          catch (err) { refused = whyNot(err, dirname(dest)); if (PASSES.has(err?.code)) unsaved.push(e.path); }
        }
        warnings.push(
          `agent modified the worca-cc CLAUDE.md section in \`${e.path}\`; the block is disposable; ${keptAt(dest, refused)}; ` +
          `apply it to \`${e.source || 'the real dir'}\` manually if intended.`,
        );
        continue;
      }
      const changed = [];
      for (const rel of await changedFiles(mounted, e.source || '')) if (!(await stillWorcas(e, mounted, rel))) changed.push(rel);
      if (!changed.length) continue;
      const dest = pipelineDir ? join(pipelineDir, 'stray', scope || 'runRoot', e.path) : null;
      const skipped = [];
      let refused = null;
      if (dest) {
        for (const rel of changed) {
          const path = join(basename(e.path), rel);               // below the folder the mount stands in
          const to = join(dest, rel);
          try {
            await inRealFolder(folder.at(), join(folder.at(), dirname(path)), async (f) => {
              const from = f.at(basename(path));
              const st = await lstat(from);
              if (st.size > RESCUE_MAX_FILE_BYTES) { skipped.push(rel || basename(e.path)); return; }
              await inRealFolder(pipelineDir, dirname(to), async (d) => {
                if (st.isSymbolicLink()) {                             // the link itself, never its target
                  const target = await readlink(from);
                  await rm(d.at(basename(to)), { force: true });       // the one an earlier rescue kept
                  await symlink(target, d.at(basename(to)));
                } else await copyRegularFile(from, d.at(basename(to)), { keepMode: true });
              });
            }, { create: false });
          } catch (err) {   // one unreadable file never costs the rest
            refused ??= whyNot(err, dirname(to));
            skipped.push(rel || basename(e.path));
            if (PASSES.has(err?.code)) unsaved.push(join(e.path, rel));
          }
        }
      }
      const label = kind === 'skill' ? `mounted skill \`${basename(e.path)}\`` : `mounted \`${e.path}\``;
      const left = skipped.length ? ` (not copied: over ${RESCUE_MAX_FILE_BYTES / 1024 / 1024} MB or unreadable: ${named(skipped)})` : '';
      const none = refused && skipped.length === changed.length;
      warnings.push(
        `agent modified ${label}; the mount is disposable; ` +
        `${none ? `the ${changed.length} changed file(s) were ${keptAt(dest, refused)}` : `rescued the ${changed.length} changed file(s) to \`${dest || '(no pipeline dir)'}\`${left}`}; ` +
        `apply it to \`${e.source || 'the real dir'}\` manually if intended.`,
      );
    } catch (err) {   // best-effort per entry; a link or a file on the way holds nothing of worca's
      if (!notThere(err)) warnings.push(`what an agent changed in the mounted \`${e.path}\` could not be looked for: ${firstLine(err)}`);
      if (PASSES.has(err?.code)) unsaved.push(e.path);
    } finally { await folder?.close(); }
  }
  return warnings;
}

/**
 * §8.11 stray scan. Anything at the run root outside RUN_ROOT_KNOWN_SET is copied
 * to `<pipelineDir>/stray/` with a loud warning, so the guarded removal below can
 * never silently lose an agent's misplaced write. A link is kept as the link it is, never as what it points at: an
 * agent could point one at a file only Worca may read. The warning says what was not kept. Never throws.
 * `unsaved` gets the names of what is not kept only for now (PASSES): the caller leaves the run root, and the next sweep
 * copies them.
 * @returns {Promise<string[]>} warnings
 */
export async function scanStrayEntries({ runRoot, pipelineDir, unsaved = [] } = {}) {
  const warnings = [];
  if (!runRoot) return warnings;
  let entries;
  try { entries = await readdir(runRoot, { withFileTypes: true }); } catch (err) {
    if (!notThere(err)) { unsaved.push(runRoot); warnings.push(`the run root could not be looked through: ${firstLine(err)}`); }
    return warnings;
  }
  // P3: `work` is worca's own only at a no-project run's root; at any other (a workspace run's cwd) it is a stray.
  const noProject = entries.some((e) => e.name === 'work') && (await readRunManifest(runRoot))?.workMode === 'none';
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (RUN_ROOT_KNOWN_SET.has(e.name) && (e.name !== 'work' || noProject)) continue;
    const stray = pipelineDir ? join(pipelineDir, 'stray') : null;
    const left = [];
    const errors = [];
    let refused = null;
    if (stray) {
      try {
        await inRealFolder(runRoot, runRoot, (from) => inRealFolder(pipelineDir, stray, (to) => copyTreeEntry(from, to, e.name, left, { errors })));
      } catch (err) { refused = whyNot(err, stray); errors.push(err); }
      if (errors.some((err) => PASSES.has(err?.code))) unsaved.push(e.name);
    }
    const target = e.isSymbolicLink() ? await readlink(join(runRoot, e.name)).catch(() => null) : null;
    const kept = left.includes(e.name) ? `not kept: \`${e.name}\` could not be read`
      : `${keptAt(stray && join(stray, e.name), refused)}${left.length ? `; not kept: ${named(left)}` : ''}`;
    warnings.push(
      `unexpected entry \`${e.name}\` at the run root (agents must write inside repos/); ` +
      `${kept}${target && !refused ? `; kept as the link it is (to \`${target}\`), not what it points at` : ''}.`,
    );
  }
  return warnings;
}

/**
 * rmGuarded for a run root that outlived its run (a kept copy, a checkout): what the end of the run could not copy out of
 * it is copied now, and while it still cannot be, the root stays for the next sweep. `warnings`: what the scan found. The end
 * of the run has said it already, unless a Check out made the root anew.
 * @returns {Promise<{ok:boolean, removed:boolean, warnings:string[], reason?:string}>}
 */
export async function releaseRunRoot(runRoot, { worcaHome, pipelineId, pipelineDir } = {}) {
  const unsaved = [];
  const warnings = await scanStrayEntries({ runRoot, pipelineDir, unsaved });
  if (unsaved.length) return { ok: false, removed: false, warnings, reason: `${runRoot} stays until the next start of Worca: ${unsaved.join(', ')} could not be copied out of it` };
  return { ...await rmGuarded(runRoot, { worcaHome, pipelineId }), warnings };
}

/**
 * §5.2 durable ledger: copy `<runRoot>/run.json` to `<pipelineDir>/run.json`
 * BEFORE the run root is removed. Never throws.
 * @returns {Promise<boolean>} true when the copy landed
 */
export async function copyRunManifestTo(runRoot, pipelineDir) {
  if (!runRoot || !pipelineDir) return false;
  if (!existsSync(runManifestPath(runRoot))) return false;   // this run root never had a manifest: nothing to keep
  try {
    await mkdir(pipelineDir, { recursive: true });
    await copyRegularFile(runManifestPath(runRoot), join(pipelineDir, RUN_MANIFEST_FILE));
    return true;
  } catch (err) {
    warnDropped('run.json copy', pipelineDir, err);
    return false;
  }
}

/**
 * Remove every injected path from one checkout (teardown per-member step 4), so
 * nothing worca-cc created can be committed dangling or outlive the run. Prunes an
 * emptied `.claude` tree too. `claudeMdSection` entries are skipped — their file is
 * the user's tracked CLAUDE.md (the fence strip of step 2 is what cleans those).
 * Each is removed in the real folder it stands in (mountFolder; `links` as in rescueModifiedMounts), so a `.claude` an
 * agent swapped for a link keeps what is behind it. Never throws: what could not go for another reason (a file held open,
 * no permission) is put in `failed` as `{ path, reason }`.
 * @returns {Promise<string[]>} the paths left alone because a link that is not the project's own stands on the way
 */
export async function removeInjectedPaths(baseDir, entries, { links = null, failed = [] } = {}) {
  const refused = [];
  if (!baseDir || !Array.isArray(entries)) return refused;
  const parents = new Set();
  for (const e of entries) {
    if (!e?.path || e.kind === 'claudeMdSection') continue;
    let folder = null;
    try {
      folder = await mountFolder(baseDir, e.path, { links });
      if (folder) await removeTreeEntry(folder, basename(e.path));
    } catch (err) {
      if (!folder && err?.code === 'ENOTDIR') { refused.push(e.path); continue; }
      failed.push({ path: e.path, reason: err?.code || String(err?.message || err) });
    } finally { await folder?.close(); }
    let rel = dirname(e.path);
    while (rel && rel !== '.' && rel !== sep) { parents.add(rel); rel = dirname(rel); }
  }
  // Deepest-first so an emptied `.claude/skills` is pruned before `.claude`.
  for (const rel of [...parents].sort((a, b) => b.length - a.length)) {
    try {
      const folder = await mountFolder(baseDir, rel, { links });
      // rmdir takes an empty folder only, and never a link: the project's own stays.
      try { if (folder) { await folder.assertSame(); await rmdir(folder.at(basename(rel))); } } finally { await folder?.close(); }
    } catch { /* best-effort: it holds something, or is gone */ }
  }
  return refused;
}
