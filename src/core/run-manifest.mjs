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
// Why: An agent can write this file: without a bound one huge run.json fills the server's memory.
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

// Why: A socket path holds about 100 bytes: below a deep run root Playwright's would be too long to open.
export function playwrightSocketsDir(env = process.env) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'u';
  return typeof env.PWTEST_SOCKETS_DIR === 'string' && env.PWTEST_SOCKETS_DIR ? env.PWTEST_SOCKETS_DIR : join(tmpdir(), `worca-pw-${uid}`);
}

// Why: A process that outlived its run can swap a folder here for a link: a plain rm could delete behind it.
export async function removeRunScratch(runRoot) {
  const dir = runScratchDir(runRoot);
  if (dir) await removeFolderTree(dirname(runRoot), dir).catch(() => {});
}

/** The merged MCP config a run passes via --mcp-config (run-context.mjs §5.5). */
export const RUN_MCP_FILE = 'mcp.json';
// Why: This file can hold literal secrets: without this they stay on disk in every run root that is kept.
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

// Why: An agent can plant a link at run.json: a plain write would overwrite the file it points at.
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

// Why: Followed, a link an agent plants here would copy a file only Worca may read into run.json.
export async function readRunManifest(runRoot, { strict = false } = {}) {
  if (!runRoot) return null;
  try {
    return parseJsonOr(await readRegularText(runManifestPath(runRoot), { maxBytes: RUN_MANIFEST_MAX_BYTES }), null, { accept: 'record' });
  } catch (err) {
    if (strict && PASSES.has(err?.code)) throw err;
    return null;
  }
}

// Why: Every change reads and writes the whole file: without turns, one of two at once is lost.
const manifestQueue = createKeyedQueue();
const inTurn = (runRoot, fn) => (runRoot ? manifestQueue.run(resolve(runRoot), fn) : Promise.resolve(false));
// Why: A file that cannot be read for now is not an empty one: the next write would drop all it says.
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

// Why: Calling updateRunManifest in here would wait for its own turn and hang for good.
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

// Why: A folder that cannot be read must throw: taken as empty, an agent's edits in it would be deleted.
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

// Why: With no source to compare, every file counts as changed: skipped, an agent's edits would be lost.
async function changedFiles(mounted, source) {
  const out = [];
  for (const rel of await filesUnder(mounted)) {
    const a = rel ? join(mounted, rel) : mounted;
    const b = rel ? join(source, rel) : source;
    // Why: run.json names the source and an agent can write it: listing it could walk the whole disk.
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

// Why: An agent can write run.json and plant links: only mountFolder keeps this inside the checkout.
// What lands in `unsaved` is deleted with the mount unless the caller keeps it.
export async function rescueModifiedMounts({ baseDir, entries, pipelineDir, scope, pipelineId, links = null, unsaved = [] } = {}) {
  const warnings = [];
  if (!baseDir || !Array.isArray(entries) || !entries.length) return warnings;
  // Why: The scope is a run.json key, which an agent can write: `..` in it would put the copy outside stray/.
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
                  // Why: An earlier rescue may have left a link here: symlink would fail and the newer one be lost.
                  await rm(d.at(basename(to)), { force: true });       // the one an earlier rescue kept
                  await symlink(target, d.at(basename(to)));
                } else await copyRegularFile(from, d.at(basename(to)), { keepMode: true });
              });
            }, { create: false });
          // Why: Thrown on, one unreadable file would cost the agent's edits in all the files after it.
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

// Why: An agent can link here to a file only Worca may read: a copy of the target would hand it over.
export async function scanStrayEntries({ runRoot, pipelineDir, unsaved = [] } = {}) {
  const warnings = [];
  if (!runRoot) return warnings;
  let entries;
  try { entries = await readdir(runRoot, { withFileTypes: true }); } catch (err) {
    if (!notThere(err)) { unsaved.push(runRoot); warnings.push(`the run root could not be looked through: ${firstLine(err)}`); }
    return warnings;
  }
  // Why: Only a no-project run's work/ is Worca's own: at any other root it is an agent's file, and would be lost.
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
    // Why: This entry names the project's own CLAUDE.md: without the skip the user's file is deleted.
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
      // Why: `rm` would delete the project's own link here when the folder behind it is empty.
      try { if (folder) { await folder.assertSame(); await rmdir(folder.at(basename(rel))); } } finally { await folder?.close(); }
    // Why: A project often has files of its own here: without the catch, ENOTEMPTY would break the teardown.
    } catch { /* best-effort: it holds something, or is gone */ }
  }
  return refused;
}
