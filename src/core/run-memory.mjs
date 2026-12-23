// src/core/run-memory.mjs — the memory notes of a live run: the two copies its agents get (one to read, one to write), the
// ledger beside them, the sync back into the store after every execution and what a defragment run reports. The engine
// config files Worca writes into a checkout (.cursor/, .gemini/) are registered here too: like the notes, they are
// Worca's own files in the project's folder and must stay out of its commit.
//
// Each function is a method of the run harness (`host`), which keeps the state and one line per method; they call each
// other through it, so a method replaced on a harness is the one that runs.
import { join, relative, resolve, sep, dirname, basename } from 'node:path';
import { existsSync } from 'node:fs';
import { isTestPipeline } from './runs/run-rows.mjs';
import { appendAudit } from './runs/run-record.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { mountFolder } from './mount-folder.mjs';
import { readRegularText } from './regular-file.mjs';
import { readFolderManifest, manifestHas } from './folder-copy.mjs';
import { memoryCaps } from './settings.mjs';
import {
  memoryRulesPath, MEMORY_RULES_REL, memoryWorkPath, mountDirs, mountMemory, memoryLoadedPath, readFrozenSet,
  writeFrozenCopies, frozenManifest, renderRoleNotes, MEMORY_INJECTED_ENTRY, syncBack, withStoreLock, refreshMount,
  restoreRulesCopy, memoryTotals,
} from './memory-sync.mjs';
import { captureProposals } from './memory-proposals.mjs';
import {
  rulesHaveScopedNote, memoryLoadLogPath, createUsageTally, drainMemoryLoads, noteOfMemoryRel, recordMemoryUsage,
} from './memory-usage.mjs';
import {
  memoryRoot, listMemory, renderMemoryBlock, SANDBOX_SOURCE_PREFIX, isHeldSource, readScopeState, bumpScopeState,
  memoryScopeReport, renderDefragBrief,
} from './memory-store.mjs';
import {
  memoryLoadPlans, loadFilteredDirs, isTeamMemoryOn, refreshTeamLayerWithin, mountTeamLayer, teamChangesFromSync,
  queueTeamChanges, teamClientText,
} from './memory-team.mjs';
import { updateRunManifest } from './run-manifest.mjs';
import { realDirsBelow } from './run-context.mjs';
import {
  ENGINE_PROJECT_FILES, ALL_PROJECT_FILES, worcaOwnsProjectFile, excludeLine,
} from './engines/project-files.mjs';
import { clip } from './run-text.mjs';
import { isObj } from '../shared/is.mjs';

/** The tools whose `file_path` can be a memory write. */
const MEMORY_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

// Memory usage (memory-usage.mjs): a Read of a note file is a `read`. Cursor and Copilot reads normalise to `Read` too.
const MEMORY_READ_TOOLS = new Set(['Read']);

/** C9: the failed-write reason of a note an agent changed, added or deleted in the read-only rules copy. */
const RULES_COPY_PUT_BACK = 'changed in the read-only copy and put back; write into the memory directories instead';

/** The human text of a tool result: a string, or the FIRST text block; `<tool_use_error>`
 *  tags stripped (the CLI wraps some errors in them). '' when there is none. */
function toolResultText(result) {
  const c = result?.content;
  const raw = typeof c === 'string' ? c
    : Array.isArray(c) ? (c.find((x) => x?.type === 'text' && typeof x.text === 'string')?.text || '') : '';
  return raw.replace(/<\/?tool_use_error>/g, '').trim();
}

/** Absolute `<pipeline.dir>/memory.json` — the durable memory ledger (amendment A2). */
export function memoryLedgerPath(host) { return join(host.pipeline.dir, 'memory.json'); }

/**
 * The ledger a resume or a stop syncs from, checked (C8). memory.json lives in the pipeline dir, which the run's agents
 * can write, so it never picks the folder a sync reads nor the scope it writes. `cwd` is the run cwd (null on a stop
 * without one), `mount` the recomputed writable path, `dirs` the run's own mountDirs. Answers null when there is no
 * usable ledger (missing, a link, a FIFO, not `{ baseline: {…}, dirs: […] }`), else
 * `{ mount, legacyMount, dirs, dropped, baseline, changes }`:
 *  - `mount`: the recomputed writable path, or — the one exception, a run paused before the write split — the run's own
 *    `memoryRulesPath(cwd)` when the ledger names exactly it and it is a real folder below the cwd (`legacyMount`);
 *  - `dirs`: the run's own dir objects (the scope is the RUN's) whose rel the ledger names, in the run's order;
 *    `dropped`: the ledger rels this run does not mount, each warned once;
 *  - `baseline`: the ledger's baseline without the keys outside the kept rels; `changes`: its change list.
 */
export async function checkedMemoryLedger(host, { cwd, mount, dirs }) {
  let ledger;
  try { ledger = JSON.parse(await readRegularText(host._memoryLedgerPath())); } catch { return null; }
  if (!isObj(ledger) || !isObj(ledger.baseline) || !Array.isArray(ledger.dirs)) return null;
  const named = new Set(ledger.dirs.filter((d) => typeof d?.rel === 'string').map((d) => d.rel));
  const kept = dirs.filter((d) => named.has(d.rel));
  const own = new Set(dirs.map((d) => d.rel));
  const dropped = [...named].filter((rel) => !own.has(rel));
  for (const rel of dropped) host._memoryWarn(`memory: memory.json names ${rel}, which this run does not mount; ignored`);
  // A baseline key is `<rel>/<name>.md` (baselineKey); a name never holds a `/`.
  const keptRels = new Set(kept.map((d) => d.rel));
  const relOf = (key) => { const i = key.lastIndexOf('/'); return i > 0 ? key.slice(0, i) : null; };
  const baseline = Object.fromEntries(Object.entries(ledger.baseline).filter(([key]) => keptRels.has(relOf(key))));
  const rules = cwd ? memoryRulesPath(cwd) : null;
  const legacyMount = !!rules && ledger.mount === rules && existsSync(rules) && await realDirsBelow(cwd, MEMORY_RULES_REL);
  // D24: memory.json is agent-writable; memoryTotals throws on a null entry, and the state carries memorySummary() from the restore on.
  return { mount: legacyMount ? rules : mount, legacyMount, dirs: kept, dropped, baseline, changes: Array.isArray(ledger.changes) ? ledger.changes.filter(isObj) : [] };
}

/** Mount the memory store into this run — best-effort. Memory is additive (spec §4.3):
 *  a store/mount fs failure degrades the run to "no memory" (no pointer block, no sync) and is
 *  logged + audited; it never pauses the run at 'setup', where the replay would hit the
 *  same error again. EXCEPTION (amendment B8): a DEFRAGMENT run (`host.memoryScope` set) IS
 *  its mount — the error is rethrown and run()'s setup failure policy parks the run
 *  paused/error with setupIncomplete, so a retryable mount failure can resume. */
export async function mountRunMemory(host, { resume = false } = {}) {
  if (!host.pipeline?.dir) return;
  // D19: a test try uses no memory. Nothing is mounted, so host.memory stays null and _syncMemory never writes back.
  // The row check covers a resumed try (its opts no longer carry workflowTest). A plain run started without memory
  // (#943 `noMemory`) is not a try: it takes the memoryOff arm below, which writes the audit line once.
  if (host.opts.workflowTest === true || isTestPipeline(host.pipeline.id)) return;
  if (host.memoryOff) {
    if (!resume) await appendAudit(host.pipeline.dir, 'Memory: off for this run (started without memory).');
    host._log('memory', 'info', 'Memory: off for this run; its agents load no memory notes and write none');
    return;
  }
  try { await host._mountMemoryUnguarded({ resume }); }
  catch (err) {
    host.memory = null; host.memoryBlock = ''; host._memoryBlocks = null; host.state.memoryMount = null; host.state.memoryRules = null;
    if (existsSync(host._memoryLedgerPath())) await host._writeMemoryLedger({ neutralised: true });
    const why = String(err?.message || err).split('\n')[0];
    // A defragment run IS its mount (B8): rethrow, and run()'s setup failure policy parks the run
    // as paused/error with setupIncomplete — a retryable mount failure resumes, a persistent one
    // stays visible. An ordinary run degrades to "no memory" as in P1.
    if (host.memoryScope) {
      await appendAudit(host.pipeline.dir, `Memory: not mounted (${why}); a defragment run cannot continue.`);
      throw new Error(`memory not mounted: ${why}`);
    }
    host._log('memory', 'warn', `memory not mounted: ${why}; this run's agents see no memory and their memory writes are not captured`);
    await appendAudit(host.pipeline.dir, `Memory: not mounted (${why}).`);
  }
}

/**
 * Mount the memory store into this run twice: the read-only rules copy at
 * `<runCwd>/.claude/rules/worca` (where Claude Code discovers rules natively — run root on a
 * detached workspace run, the primary worktree otherwise) and the writable copy at
 * `<pipeline.dir>/memory` (the sync-back mount, outside every checkout). Always recomputed,
 * never the ledger's absolute paths.
 * On resume, the previous segment's ledger is read first and its mount is synced back BEFORE
 * anything else (§5 "resume of a paused run"): the sync is pure fs and needs neither git nor
 * the tracked guard, so a guard that fails only NOW (git broken, the previous segment's agent
 * staged the mount) can never lose the interrupted segment's writes. An ordinary local run then
 * keeps its writable copy and the baseline that sync returned, when the Resume rule holds
 * (_resumeKeep, I4); only its rules copy is rebuilt from the frozen set.
 */
export async function mountRunMemoryUnguarded(host, { resume }) {
  const root = memoryRoot();
  // Pre-setup there is no run cwd, and the LIVE checkout must never take a rules copy.
  const cwd = host.runCwd || null;
  if (!cwd || (cwd === host.projectDir && host.workMode !== 'none')) throw new Error('no run cwd to mount into');
  if (!host.pipeline?.dir) throw new Error('no pipeline dir for the writable memory copy');
  // Two copies (memory-write-split design D1): the READ-ONLY rules copy inside the cwd, where Claude
  // Code loads it and refuses every write (`.claude` is a protected path); the WRITABLE copy — the
  // sync-back mount — under the pipeline dir, outside every checkout, reached by --add-dir.
  const rules = memoryRulesPath(cwd);
  // P3-D19: a run without a project's work/ was the agents' cwd — never mount (the mount removes first) through a
  // `.claude` an agent swapped for a link.
  if (host.workMode === 'none' && !(await realDirsBelow(cwd, MEMORY_RULES_REL))) throw new Error(`${MEMORY_RULES_REL} in work/ is not the run's own folder`);
  const mount = memoryWorkPath(host.pipeline.dir);
  // §8.8 scope of the record: 'runRoot' when the cwd IS the run root, else the member whose
  // checkout is the cwd (the primary member on single and legacy-workspace runs).
  const scope = (host.runRoot && cwd === host.runRoot) ? 'runRoot'
    : ([...host.workDirs.entries()].find(([, d]) => d === cwd)?.[0] ?? null);
  if (!scope) throw new Error(`run cwd ${cwd} is neither the run root nor a member checkout`);
  const dirs = mountDirs({ members: host.members, isWorkspace: host.isWorkspace, memoryScope: host.memoryScope });
  const onError = (p, err) => host._memoryReadWarn(p, err);
  // I4: `{ baseline }` when this resume keeps the writable copy; null rebuilds both copies from the frozen set.
  let keep = null;
  if (resume) {
    // C8: the checked ledger — the run's own scopes, read from the run's own writable copy, never a path from the file.
    const ledger = await host._checkedMemoryLedger({ cwd, mount, dirs });
    let synced = null;
    if (ledger) {
      host.memoryChanges = ledger.changes;
      host.state.memory = host.memorySummary();   // rides the first frame after the remount (C7)
      // The interrupted segment's writes live in the writable copy since the write split, in the in-checkout
      // `.claude/rules/worca` for a run paused before it (a pause keeps the checkout, so that dir is still there): the
      // checked ledger's mount. The recomputed paths are used from here on.
      const prev = ledger.mount;
      try {
        // What it returns is kept (I4): on the resuming harness host.memory is not set yet, so the sync publishes no
        // baseline of its own.
        synced = await host._syncMemoryWith({ mount: prev, dirs: ledger.dirs, baseline: ledger.baseline, nodeId: 'resume', executionId: null, agentKey: null, label: 'the interrupted execution' });
      } catch (err) {
        // Defensive — syncBack does not reject today (every fs error is per-file or routed
        // through onError). If it ever does: do NOT remount over unsynced writes; keep the
        // PREVIOUS mount + baseline so the next execution's sync retries them.
        host._log('memory', 'warn', `memory: the interrupted execution's writes could not be synced (${err?.message || err}); keeping the previous mount`);
        host.memory = { root, mount: prev, rules: null, dirs: ledger.dirs, baseline: ledger.baseline };
        host.state.memoryMount = prev; host.state.memoryRules = null;
        // Register in every case: the rules copy of the interrupted segment (if any) is still inside
        // the checkout and must stay excluded from the commit and removed at teardown. Idempotent.
        await host._registerMemoryMount(scope);
        host._refreshMemoryBlock();
        return;
      }
    }
    keep = await host._resumeKeep({ ledger, synced, mount, dirs });
  }
  // A checkout that TRACKS the mount path would have its committed files overwritten, excluded
  // from the commit and deleted at teardown — refuse, like the skill mount's trackedNames guard.
  // `:(icase)`: on a case-insensitive file system a repo tracking `.Claude/rules/worca` would
  // otherwise pass the guard and have those files rm'd through the case-folded path. The
  // detached workspace run root has no git and no check.
  if (scope !== 'runRoot' && host._memberWorkMode(scope) !== 'git') {
    // No index to ask: the copy-time manifest says whether the FOLDER itself holds the mount path ('none' has none).
    const manifest = host._memberWorkMode(scope) === 'folder' ? await readFolderManifest(host._folderFilesFor(scope).manifest) : null;
    if (manifest && manifestHas(manifest, MEMORY_RULES_REL)) throw new Error(`the folder has its own ${MEMORY_RULES_REL}; rename it`);
  } else if (scope !== 'runRoot') {
    const tracked = await host._git(['ls-files', '--', `:(icase)${MEMORY_RULES_REL}`], { cwd });
    if (!tracked.ok) throw new Error(`cannot tell whether the checkout tracks ${MEMORY_RULES_REL} (git ls-files: ${tracked.stderr.trim() || `exit ${tracked.code}`})`);
    // The way out differs: an ordinary run has nowhere else to go (its checkout IS the project's),
    // a defragment targets a scope and can be started from any other project's checkout.
    if (tracked.stdout.trim()) throw new Error(`the checkout tracks ${MEMORY_RULES_REL}; untrack it${host.memoryScope ? ' (or start the defragment from another project)' : ''}`);
  }
  // Register BEFORE anything touches the disk: a mount that fails half-way (EACCES, a Windows
  // EBUSY past the retries) leaves files under the cwd, and only the §8.8 entry keeps them out
  // of the commit and gets them removed at teardown. Idempotent, harmless on failure.
  await host._registerMemoryMount(scope);
  if (!host.memoryScope) { await host._mountFrozenMemory({ root, mount, rules, dirs, onError, keep, scope }); return; }
  // ── a Memory defragment run: mounted from the store, synced straight back (its writes ARE the new content) ──
  // Team memory (phase 1a): bring each opted-in project's team layer up to date FIRST — following the team rewrites
  // this machine's unedited tracked copies, and the two copies below must already carry that. Bounded; never throws.
  await host._refreshTeamMemory(dirs);
  // What each project loads (team-memory-load-choice.md): a project whose team memory loads team notes only mounts
  // just its local notes that are team notes, in BOTH copies (an engine without rules, and an Explore or Plan
  // sub-agent, read the writable copy). A defragment run works on every local note.
  const plans = host.memoryScope ? new Map() : await memoryLoadPlans(dirs);
  const loadDirs = loadFilteredDirs(dirs, plans);
  // The WRITABLE copy: a copy of the mounted scopes (agents edit existing files in place;
  // syncBack diffs it against this baseline). Outside git — no sentinel.
  const ownSource = host._memorySource();   // a sandbox run reads back its own held writes (memory-store isHeldSource)
  const m = await mountMemory({ root, mount, dirs: loadDirs, onError, ownSource });
  // The READ-ONLY rules copy: the same files where the CLI discovers them. Its baseline is
  // irrelevant (nothing syncs back from it). `<rules>/.gitignore` = `*` keeps it out of an agent's
  // own `git add -A`, a staging pre-commit hook, snapshotWorktreePatch's bare `git add -A` and the
  // reviewer's `git status`; the §8.8 `:(exclude)` pathspec stays as defence in depth.
  await host._inRulesFolder(cwd, scope, (within) => mountMemory({ root, mount: rules, dirs: loadDirs, onError, gitIgnore: true, ownSource, within }));
  // …then the team folder(s) of the READ-ONLY copy only (decision D2): an agent changes a team note by writing a
  // same-named local note, which shadows it here and is shared on sync. A defragment run works on local notes only.
  const team = host.memoryScope ? [] : (await host._mountTeamDirs(rules, dirs, plans)) ?? [];
  host.memory = { root, mount, rules, dirs, baseline: m.baseline, team, scoped: await host._memoryScoped(rules) };
  for (const d of loadDirs) if (d.only) {
    const hidden = (await listMemory(root, d.scope).catch(() => [])).length - d.only.size;
    if (hidden > 0) host._log('memory', 'info', `team memory: ${d.label} loads team notes only; ${hidden} local note(s) not loaded`);
  }
  host.state.memoryMount = mount;
  host.state.memoryRules = rules;
  host._refreshMemoryBlock();
  await host._writeMemoryLedger();
  host._log('memory', 'info', `Memory mounted: ${m.files} file(s) across ${dirs.length} scope(s); loaded from ${rules}, written to ${mount}`);
}

/** Runs `fn(folder)` with the folder that holds the rules copy in the run's cwd, made where missing. Throws when a link an
 *  agent put on the way to it stands there: the copy is removed first, and never through one. */
export async function inRulesFolder(host, cwd, scope, fn) {
  const folder = await mountFolder(cwd, MEMORY_RULES_REL, { links: scope === 'runRoot' ? false : host._mountLinks(scope), create: true });
  if (!folder) throw new Error(`the run's cwd ${cwd} is missing`);
  host._rulesIn = scope;                                    // the copy was made, or half of it: see _removeMounts
  try { return await fn(folder); } finally { await folder.close(); host._noteMounts(scope, { only: MEMORY_RULES_REL }); }
}

/**
 * An ordinary run's memory, frozen at its start (#943): the first mount copies the store's notes and the team notes once
 * into `<pipeline.dir>/memory-loaded` and builds the writable copy, the rules copy and the role notes from that set;
 * every resume builds the rules copy and the role notes from it again, so every step of the run, and a resume days
 * later, loads the same notes. `keep` (`{ baseline }`, _resumeKeep): the resume keeps the writable copy, which holds
 * what the run wrote, with the baseline its resume sync returned (I4); without it the writable copy is rebuilt too.
 * The ledger records the set (`loaded`: its sha256 and every file's), each step its `memory` field.
 */
export async function mountFrozenMemory(host, { root, mount, rules, dirs, onError, scope, keep = null }) {
  const loaded = memoryLoadedPath(host.pipeline.dir);
  const resumed = existsSync(loaded);
  if (!resumed) {
    // Team memory (phase 1a): bring each opted-in project's team layer up to date FIRST — following the team rewrites
    // this machine's unedited tracked copies, and the set must already carry that. Bounded; never throws.
    await host._refreshTeamMemory(dirs);
    // What each project loads (team-memory-load-choice.md): a project whose team memory loads team notes only mounts
    // just its local notes that are team notes.
    const plans = await memoryLoadPlans(dirs);
    const loadDirs = loadFilteredDirs(dirs, plans);
    await mountMemory({ root, mount: loaded, dirs: loadDirs, onError });
    // Team notes go into the set's team folder(s) only: an agent changes one by writing a same-named local note (D2).
    await host._mountTeamDirs(loaded, dirs, plans);
    for (const d of loadDirs) if (d.only) {
      const hidden = (await listMemory(root, d.scope).catch(() => [])).length - d.only.size;
      if (hidden > 0) host._log('memory', 'info', `team memory: ${d.label} loads team notes only: ${hidden} local note(s) not loaded`);
    }
  }
  const entries = await readFrozenSet(loaded, { onError });
  // `mount: null` writes the rules copy only and never touches the writable copy.
  const written = await host._inRulesFolder(host.runCwd, scope, (rulesIn) => writeFrozenCopies({ entries, mount: keep ? null : mount, rules, dirs, rulesIn }));
  const baseline = keep ? keep.baseline : written;
  const teamCount = entries.filter((e) => /^team(\/|$)/.test(e.rel) && !e.roles.length).length;
  host.memory = { root, mount, rules, dirs, baseline, entries, manifest: frozenManifest(entries),
    team: teamCount ? [{ count: teamCount }] : [], scoped: await host._memoryScoped(rules) };
  host.state.memoryMount = mount;
  host.state.memoryRules = rules;
  host._refreshMemoryBlock();
  await host._writeMemoryLedger();
  const always = entries.filter((e) => e.alwaysOn).reduce((n, e) => n + e.bytes, 0);
  host._log('memory', 'info', `Memory ${resumed ? 'mounted again from the set this run started with' : 'frozen for this run'}${keep ? ' (the writable copy keeps what the run wrote)' : ''}: ${entries.length} file(s) across ${dirs.length} scope(s), ${always} bytes load into every agent; set ${host.memory.manifest.set.slice(0, 12)}`);
}

/**
 * The Resume rule (I4): `{ baseline }` — keep the writable copy as the interrupted execution left it, with the baseline
 * its resume sync returned (`synced`: it remembers the bytes it synced from that copy, so the two describe each other) — only when
 * ALL hold: (1) an ordinary local run; (2) a checked ledger whose mount is the recomputed writable path, not the
 * in-checkout one of a run paused before the write split; (3) the resume sync ran (a throw returned earlier); (4)
 * `memory-loaded` exists; (5) the ledger named every dir of the run and dropped none, and every scope folder is a real
 * folder under the mount. Else null: both copies are rebuilt from the frozen set. It lists what must hold, not what must
 * not: a kept copy with a baseline that does not describe it would re-write and re-stamp every frozen note `run:<id>`
 * at the next sync. When (1) holds and another fails, one warn line names it — except on a run that never mounted
 * (no ledger, no frozen set), which has nothing to lose.
 */
export async function resumeKeep(host, { ledger, synced, mount, dirs }) {
  if (!host._ordinaryLocalRun()) return null;
  const loaded = existsSync(memoryLoadedPath(host.pipeline.dir));
  let why = !ledger ? 'no usable memory.json'
    : ledger.legacyMount ? 'the run was paused before the write split'
      : !loaded ? 'memory-loaded is missing'
        : (ledger.dropped.length || ledger.dirs.length !== dirs.length) ? 'memory.json does not name exactly the run\'s scopes'
          : null;
  // A folder an agent removed, or swapped for a link or a file, is no scope folder: syncBack skipped it, and the
  // baseline still vouches for its notes (realDirsBelow lstats every folder from the pipeline dir down).
  for (const d of why ? [] : dirs) {
    const dir = join(mount, ...d.rel.split('/'));
    if (!existsSync(dir) || !(await realDirsBelow(host.pipeline.dir, relative(host.pipeline.dir, dir)))) { why = `the scope folder ${d.rel} is missing from the writable copy or not a folder`; break; }
  }
  if (!why) return { baseline: synced.baseline };
  if (ledger || loaded) host._log('memory', 'warn', `memory: the resume rebuilt the writable copy from the set this run started with (${why}); it no longer holds what the run stored`);
  return null;
}

/** The `memory` field of one execution's record (#943): what that step loaded. 'off' on a run started without
 *  memory; null on a run whose memory is not frozen (a defragment run, a mount that failed). */
export function memoryStepRecord(host, role) {
  if (host.memoryOff) return { mode: 'off' };
  const m = host.memory;
  if (!m?.manifest) return null;
  const key = String(role || '').toLowerCase();
  const roleNotes = key ? m.entries.filter((e) => e.roles.includes(key)).map((e) => e.path) : [];
  return { mode: 'frozen', set: m.manifest.set, files: m.entries.filter((e) => !e.roles.length).length, ...(roleNotes.length ? { roleNotes } : {}) };
}

/** The memory text one agent's system prompt carries: the pointer block worded for the step's harness (`engine`, the
 *  run's by default; another harness's is rendered once and cached until the mount changes), then its role's notes. */
export function memoryBlockFor(host, role, engine = host.claude.engine || 'claude') {
  let block = host.memoryBlock || '';
  if (engine !== (host.claude.engine || 'claude') && host.memory) {
    const cache = (host._memoryBlocks ||= new Map());
    if (!cache.has(engine)) cache.set(engine, host._renderMemoryBlock(engine));
    block = cache.get(engine);
  }
  const notes = host.memory?.entries ? renderRoleNotes(host.memory.entries, role) : '';
  return notes ? `${block}\n${notes}` : block;
}

/**
 * §8.8: the mount rides `injectedPaths[<scope>]` as a `kind:'memory'` entry — excluded from the
 * commit, the intent-to-add staging and the three result diffs (_excludePathspecs), removed at
 * teardown (removeInjectedPaths), never rescued (sync-back is its rescue). Idempotent: a resume
 * re-assembly rewrites the map without it, so it is re-added here; persisted into run.json on
 * detached runs so the boot sweep and pipeline-delete see the same set. Under legacy the map was
 * always {} — the memory entry is the ONE legacy pathspec, and the legacy `git add -A` becomes
 * `git add -A -- . :(exclude).claude/rules/worca` (§10's byte-identical contract, amended: memory
 * has been mounted in both modes since P1, and an unexcluded mount would be committed).
 */
export async function registerMemoryMount(host, scope) {
  const map = { ...(host.injectedPaths || {}) };
  map[scope] = [...(map[scope] || []).filter((e) => e?.kind !== 'memory'), { ...MEMORY_INJECTED_ENTRY }];
  host.injectedPaths = map;
  if (host.runRoot) await updateRunManifest(host.runRoot, { injectedPaths: map }).catch(() => {});
}

/**
 * Cursor reads its deny rules and MCP servers from `<cwd>/.cursor/`, Gemini CLI its MCP servers from
 * `<cwd>/.gemini/settings.json` (engines/project-files.mjs writes them per spawn).
 * They join the §8.8 set like the memory mount, in BOTH run-root modes: removed at teardown, never rescued (the
 * commit and the diffs keep them out through worca's info/exclude line and _engineConfigState, not a pathspec).
 * Scope rule as the memory mount (_mountMemoryUnguarded). Idempotent.
 * Which file is worca's is decided where it matters, by _injectedFor (the adapter's ownership ledger): a tracked
 * file or an agent's own .cursor/mcp.json is never worca's, so registering the path costs nothing and needs no git.
 * Not only on the run's engine: a resume that switched AWAY from Cursor (host.claude.engine is the resume target) still
 * has the earlier segment's files in the checkout, and both modes rebuild injectedPaths on resume.
 */
export async function registerEngineConfig(host) {
  const cwd = host.runCwd || null;
  if (!cwd || (cwd === host.projectDir && host.workMode !== 'none')) return;   // P3: a no-project run's cwd IS its projectDir (work/)
  // Every harness the run's steps use writes its own files (a Cursor step on a Claude Code run included).
  const own = [...new Set(host._harnessPlan().engines.flatMap((e) => ENGINE_PROJECT_FILES[e] || []))];
  const paths = [...own, ...ALL_PROJECT_FILES.filter((p) => !own.includes(p) && existsSync(join(cwd, p)) && worcaOwnsProjectFile(cwd, p))];
  if (!paths.length) return;
  const scope = (host.runRoot && cwd === host.runRoot) ? 'runRoot'
    : ([...host.workDirs.entries()].find(([, d]) => d === cwd)?.[0] ?? null);
  if (!scope) return;
  const map = { ...(host.injectedPaths || {}) };
  map[scope] = [...(map[scope] || []).filter((e) => e?.kind !== 'engineConfig'), ...paths.map((path) => ({ path, kind: 'engineConfig', source: null }))];
  host.injectedPaths = map;
  if (host.runRoot) await updateRunManifest(host.runRoot, { injectedPaths: map }).catch(() => {});
}

/**
 * The §8.8 entries of `key` (a member's projectKey, or 'runRoot'), minus any `engineConfig` path whose file exists
 * and is not worca's (engines/project-files.mjs worcaOwnsProjectFile): an agent may write .cursor/mcp.json as part of the task, and
 * that file must survive teardown. Nor any path a link leads to the project's own files (_leadsElsewhere). Every reader of the set for REMOVAL uses this; the commit and the diffs never
 * see an engineConfig pathspec (_excludePathspecs) and use _engineConfigState instead.
 */
export function injectedFor(host, key, dir = null) {
  const entries = host.injectedPaths?.[key] ?? [];
  if (!Array.isArray(entries)) return [];
  const base = dir || (key === 'runRoot' ? host.runRoot : host.workDirs?.get(key)) || null;
  return entries.filter((e) => (e?.kind !== 'engineConfig' || !base || worcaOwnsProjectFile(base, e.path)) && !(e?.path && base && host._leadsElsewhere(key, e, base)));
}

/**
 * The engine project files (engines/project-files.mjs ALL_PROJECT_FILES) present in checkout `dir`, split for the
 * commit and the diffs. owned: worca wrote them (worcaOwnsProjectFile) — kept out (info/exclude hides them; callers also unstage
 * them). forced: worca did not write them, the index does not hold them, and ONLY worca's own info/exclude line
 * ignores them — an agent's deliverable, force-staged. Looks at the checkout, not at injectedPaths: the exclude line
 * sits in the shared common-dir file and outlives the run that wrote it, so a later run on any engine needs this
 * too. No such file: no git command at all.
 * @returns {Promise<{owned:string[], forced:string[]}>}
 */
export async function engineConfigState(host, dir, { ignoreAbort = false } = {}) {
  const state = { owned: [], forced: [] };
  if (!dir) return state;
  const present = ALL_PROJECT_FILES.filter((p) => existsSync(join(dir, p)));
  for (const p of present) if (worcaOwnsProjectFile(dir, p)) state.owned.push(p);
  let foreign = present.filter((p) => !state.owned.includes(p));
  if (!foreign.length) return state;
  const opts = { cwd: dir, ignoreAbort };
  const pre = await host._git(['rev-parse', '--show-prefix'], opts);
  const ex = await host._git(['rev-parse', '--git-path', 'info/exclude'], opts);
  if (!pre.ok || !ex.ok || !ex.stdout.trim()) return state;          // not a work tree (a workspace run root)
  // An index entry (tracked, or intent-to-add from an earlier _stageWorkingTree) is never hidden by an ignore rule:
  // add -A stages its changes. Forcing it would make liveDiff list an unchanged tracked file as added.
  const indexed = await host._git(['ls-files', '-z', '--', ...foreign], opts);
  if (!indexed.ok) return state;
  const inIndex = new Set(indexed.stdout.split('\0').filter(Boolean));
  foreign = foreign.filter((p) => !inIndex.has(p));
  const prefix = pre.stdout.trim();
  const exclude = resolve(dir, ex.stdout.trim());                    // --git-path is relative to the cwd
  // check-ignore prints a relative source against the top of the work tree: `dir` with one `..` per prefix segment
  // (never --show-toplevel, a realpath on macOS).
  const top = resolve(dir, ...prefix.split('/').filter(Boolean).map(() => '..'));
  for (const path of foreign) {
    const r = await host._git(['-c', 'core.quotePath=false', 'check-ignore', '-v', '--no-index', '--', path], opts);
    if (r.code !== 0) continue;                                       // 1: not ignored (add -A stages it); else an error
    const left = r.stdout.trimEnd().split('\t')[0];                  // <source>:<line no>:<pattern>
    const line = excludeLine(prefix, path);
    if (!left.endsWith(`:${line}`)) continue;                        // another pattern decides: the user's
    const source = left.slice(0, -(line.length + 1)).replace(/:\d+$/, '').replace(/^"(.*)"$/, '$1');
    if (resolve(top, source) === exclude) state.forced.push(path);   // worca's file, not a global excludesFile
  }
  return state;
}

/** The `## Worca memory` pointer block: heading, one-line intro, one `Label — /abs/dir:` line per
 *  mounted scope. Depends on dirs + mount only (never on file contents), so one render per mount. */
export function refreshMemoryBlock(host) {
  host._memoryBlocks = null;
  if (!host.memory) { host.memoryBlock = ''; return; }
  host.memoryBlock = host._renderMemoryBlock(host.claude.engine);
}

/** The pointer block of the mounted memory, worded for `engine`: text P (a run in a sandbox), F (a defragment run) or L
 *  (an ordinary local run). */
export function renderBlock(host, engine) {
  const teamDir = host.memory.rules && (host.memory.team || []).some((t) => t.count > 0) ? join(host.memory.rules, 'team') : null;
  return renderMemoryBlock(host.memory.dirs.map((d) => ({ label: d.label, dir: join(host.memory.mount, d.rel) })), { engine, teamDir, direct: !!host.memoryScope, local: host._ordinaryLocalRun() });
}

/** The `onError` every memory listing gets. A junk NAME is not an I/O failure — phrasing it
 *  as "cannot read" sends the user hunting a broken disk instead of renaming a file. */
export function memoryReadWarn(host, p, err) {
  if (err?.code === 'ENAME') host._memoryWarn(`memory: ignored ${p} (invalid name; not a memory file)`);
  else host._memoryWarn(`memory: cannot read ${p}: ${err?.code || err?.message || err}`);
}

/** Record-once warnings: the pointer block is rendered once per mount. */
export function memoryWarn(host, text) {
  if (host._memoryWarned.has(text)) return;
  host._memoryWarned.add(text);
  host._log('memory', 'warn', text);
}

/** After ONE execution (orchestrator._afterExecution) — never rejects, and serialised per
 *  run: the job reads `host.memory` when the PREVIOUS sync has published its baseline.
 *  (Composite slices and parallel branches finish together; two syncs diffing against one
 *  baseline would both write and both report the same files.) */
export function syncMemory(host, nc, ctx) {
  if (!host.memory) return Promise.resolve(null);
  const job = async () => {
    if (!host.memory) return null;
    // Every frame of the execution has arrived (the runner resolved before _afterExecution); a
    // null executionId is the run-end sync and drains what unfinished executions left behind.
    const failed = host._takeFailedMemoryWrites(ctx.executionId ?? null);
    try {
      return await host._syncMemoryWith({ ...host.memory, nodeId: ctx.nodeId, executionId: ctx.executionId, agentKey: nc?.key ?? null, label: nc?.key || ctx.label || ctx.nodeId, failed });
    } catch (err) {
      host._log('memory', 'warn', `memory sync failed after ${ctx.executionId}: ${err?.message || err}`);
      return null;
    }
  };
  host._memoryTail = (host._memoryTail || Promise.resolve()).then(job, job);
  return host._memoryTail;
}

/** Team memory (phase 1a): fetch + follow for every opted-in project of this run, bounded (TEAM_MOUNT_WAIT_MS) — a
 *  slow or offline remote never holds the run start; the mount then loads the last fetched team notes. Never throws. */
export async function refreshTeamMemory(host, dirs) {
  if (host.memoryScope) return;
  const on = dirs.filter((d) => d.scope?.kind === 'project' && isTeamMemoryOn(d.scope.projectKey));
  // In parallel: a workspace run waits TEAM_MOUNT_WAIT_MS at most in all, never once per member.
  await Promise.all(on.map(async (d) => {
    const key = d.scope.projectKey;
    try {
      const r = await refreshTeamLayerWithin(key, { projectDir: host.memberByKey.get(key)?.projectDir || null });
      if (r?.timedOut) host._log('memory', 'warn', `team memory: ${d.label} is still fetching; this run loads the last fetched team notes`);
      else if (r?.error) host._log('memory', 'warn', `team memory: ${d.label} could not be fetched (${r.error}); this run loads the last fetched team notes`);
      if (r?.followed?.length) host._log('memory', 'info', `team memory: ${d.label} followed the team for ${r.followed.map((n) => `${n}.md`).join(', ')}`);
      // A follow that DELETED a local note says so: the user finds the note gone from the Memory page.
      if (r?.removed?.length) host._log('memory', 'info', `team memory: ${d.label}: removed ${r.removed.map((n) => `${n}.md`).join(', ')} here too: a teammate deleted ${r.removed.length === 1 ? 'it' : 'them'} from the team`);
      if (r?.untracked?.length) host._log('memory', 'info', `team memory: ${d.label}: ${r.untracked.map((n) => `${n}.md`).join(', ')} no longer on the team branch (it was started again): kept as local notes`);
    } catch (err) {
      host._log('memory', 'warn', `team memory: ${d.label} could not be refreshed: ${err?.message || err}`);
    }
  }));
}

/** The rules copy's team folder(s) — [] when nothing is opted in; null when the write failed (warned, never thrown):
 *  the caller keeps what it had, so one failed re-mount does not stop every later one. */
export async function mountTeamDirs(host, rules, dirs, plans) {
  try { return await mountTeamLayer({ rules, dirs, plans }); }
  catch (err) { host._log('memory', 'warn', `team memory: team notes not mounted: ${err?.message || err}`); return null; }
}

/** Queue what one sync changed in an opted-in project's scope (decision D1: never a global note); a blocked note is
 *  a warn line naming the reason, so the run log says why it stayed local. */
export async function queueTeamMemory(host, res, dirs) {
  for (const [key, names] of teamChangesFromSync(res, dirs)) {
    try {
      const q = await queueTeamChanges(key, names, { source: `run:${host.pipeline.id}` });
      if (q.skipped) continue;
      // A note this sync DELETED is queued as a removal from the team — every teammate's unedited copy follows it (D3):
      // the run log must never call that "sharing".
      const gone = new Set(teamChangesFromSync({ deleted: res?.deleted }, dirs).get(key) || []);
      const shared = q.queued.filter((n) => !gone.has(n));
      const removing = q.queued.filter((n) => gone.has(n));
      if (shared.length) host._log('memory', 'info', `team memory: sharing ${shared.map((n) => `${n}.md`).join(', ')}`);
      if (removing.length) host._log('memory', 'info', `team memory: removing ${removing.map((n) => `${n}.md`).join(', ')} from the team`);
      for (const b of q.blocked) host._log('memory', 'warn', `team memory: ${b.name}.md stays on this machine: ${b.reason}; edit it to share it`);
    } catch (err) {
      host._log('memory', 'warn', `team memory: could not queue ${names.join(', ')}: ${err?.message || err}`);
    }
  }
}

/** The provenance this run's memory writes carry. A remote run's agents ran in a sandbox, so what they wrote is
 *  held for review (`sandbox:`, memory-store isHeldSource; security evaluation 2026-10-21, E5). */
export function memorySource(host) {
  if (host.execEnvKind !== 'local') return `${SANDBOX_SOURCE_PREFIX}${host.pipeline.id}`;
  return `${host.memoryScope ? 'defrag' : 'run'}:${host.pipeline.id}`;
}

/** This run writes the store directly (D1): a defragment run, or a run on this machine. Only an ordinary run in a
 *  sandbox proposes. `execEnvKind` is fixed for the run's life, so the prompt and the sync never disagree. */
export function memoryDirect(host) { return !!host.memoryScope || host.execEnvKind === 'local'; }

/** An ordinary run on this machine: its prompt is text L (memory-store renderMemoryBlock `local`). */
export function ordinaryLocalRun(host) { return !host.memoryScope && host.execEnvKind === 'local'; }

/** The sync of an ordinary run in a sandbox (until the owner decides Q2): what the execution wrote becomes proposals a
 *  person approves, and the writable copy goes back to the frozen set. Nothing reaches the store, so nothing is shared
 *  with the team either. */
export async function proposeMemoryWith(host, { mount, dirs, baseline, nodeId, executionId, agentKey, label, failed = [] }) {
  const now = new Date().toISOString();
  const entries = host.memory?.mount === mount && host.memory.entries ? host.memory.entries
    : await readFrozenSet(memoryLoadedPath(host.pipeline.dir), { onError: (p, err) => host._memoryReadWarn(p, err) });
  const res = await captureProposals({ root: memoryRoot(), runId: host.pipeline.id, mount, dirs, baseline, entries, executionId, agentKey, now,
    onWarn: (w) => host._log('memory', 'warn', w) });
  if (res.proposed.length || res.rejected.length || failed.length) {
    host.memoryChanges.push({ executionId, nodeId, agentKey, at: now, added: [], modified: [], deleted: [], proposed: res.proposed, rejected: res.rejected, failed });
    host.state.memory = host.memorySummary();   // before any await: a sibling's frame never carries changes without their totals
    const name = (r) => `${r.scope ? `${r.scope}/` : ''}${r.name}.md`;
    const head = `Memory: ${res.proposed.length} proposal(s)${res.rejected.length ? ` (${res.rejected.length} rejected)` : ''}${failed.length ? ` (${failed.length} failed)` : ''} by ${label}`;
    const details = [
      ...res.proposed.map((r) => `${r.kind === 'delete' ? 'remove' : 'write'} ${name(r)}`), ...res.rejected.map((r) => `rejected ${name(r)}: ${r.reason}`),
      ...failed.map((r) => `failed ${name(r)}: ${r.reason}`),
    ];
    host._log('memory', 'info', `${head}: ${details.join('; ')}; waiting for approval in Settings › Memory`, { nodeId, executionId });
    for (const r of failed) host._log('memory', 'warn', `memory: ${name(r)} written by ${label} never reached the writable copy: ${r.reason}`, { nodeId, executionId });
    await appendAudit(host.pipeline.dir, `${head}: ${details.join('; ')}`);
    await host._recordFailedWrites(failed, now);
  }
  await host._recordMemoryUsage({ res: null, dirs, executionId });
  if (host.memory && host.memory.mount === mount) await host._writeMemoryLedger();
  return { ...res, total: res.proposed.length, added: [], modified: [], deleted: [] };
}

export async function syncMemoryWith(host, o) {
  if (!host._memoryDirect()) return host._proposeMemoryWith(o);
  const { mount, dirs, baseline, nodeId, executionId, agentKey, label } = o;
  const now = new Date().toISOString();
  const source = host._memorySource();
  const res = await syncBack({
    root: memoryRoot(), mount, dirs, baseline, source, now,
    caps: memoryCaps(host._settingsScope()), onWarn: (w) => host._log('memory', 'warn', w),
    onError: (p, err) => host._memoryReadWarn(p, err),
    // Team memory (phase 1a): a note's `team:` marker is worca's, never the writable copy's line from mount time (D10).
    prepare: teamClientText,
  });
  // `mount` equals host.memory.mount for every in-run sync and for a same-process resume;
  // an OLD instance can never race a resumed one because the scheduler drains in-flight
  // executions before the run reports 'paused' (graph/dataflow.mjs, the pause drain).
  if (host.memory && host.memory.mount === mount) host.memory.baseline = res.baseline;
  // C9: an ordinary local run's read-only copy goes back to the frozen set after every sync (I2); what an agent changed
  // there is a failed write of this execution. The stop re-attach and the resume sync have no `rules` / `entries`.
  const putBack = host._ordinaryLocalRun() && host.memory && host.memory.mount === mount && host.memory.rules && host.memory.entries
    ? await host._putBackRulesCopy() : [];
  const failed = [...(o.failed || []), ...putBack];
  // C6a: a note the store refused (full scope, size cap, name, case twin, store error) is reported and counted against
  // its scope, so the health card reads "Writes failing". syncBack reports a refusal once per text: counted once.
  const refused = host._ordinaryLocalRun() ? res.rejected : [];
  if (res.total || res.rejected.length || failed.length) {
    host.memoryChanges.push({
      executionId, nodeId, agentKey, at: now,
      added: res.added, modified: res.modified, deleted: res.deleted, rejected: res.rejected, failed,
    });
    host.state.memory = host.memorySummary();   // before any await: a sibling's frame never carries changes without their totals
    const head = `Memory: +${res.added.length} ~${res.modified.length} -${res.deleted.length}` +
      `${res.rejected.length ? ` (${res.rejected.length} rejected)` : ''}${failed.length ? ` (${failed.length} failed)` : ''} by ${label}`;
    const held = isHeldSource(source) && (res.added.length || res.modified.length)
      ? '; held for review: written in a sandbox, so no other run or chat loads it until you approve it in Memory' : '';
    const name = (r) => `${r.scope ? `${r.scope}/` : ''}${r.name}.md`;
    const details = [
      ...res.added.map((r) => `added ${name(r)}`), ...res.modified.map((r) => `updated ${name(r)}`),
      ...res.deleted.map((r) => `deleted ${name(r)}`), ...res.rejected.map((r) => `rejected ${name(r)}: ${r.reason}`),
      ...failed.map((r) => `failed ${name(r)}: ${r.reason}`),
    ];
    host._log('memory', 'info', `${head}: ${details.join('; ')}${held}`, { nodeId, executionId });
    // A failed write is the one memory outcome nobody asked for: warn, per file, so it is visible in
    // the run log without opening the 300 KB transcript.
    for (const r of failed) host._log('memory', 'warn', `memory: ${name(r)} written by ${label} never reached the store: ${r.reason}`, { nodeId, executionId });
    for (const r of refused) host._log('memory', 'warn', `memory: ${name(r)} written by ${label} was refused by the store: ${r.reason}`, { nodeId, executionId });
    await appendAudit(host.pipeline.dir, `${head}: ${details.join('; ')}${held}`);
    // The sync's own dirs: the resume sync runs before host.memory is set.
    await host._recordFailedWrites([...failed, ...refused], now, dirs);
  }
  // Never a defragment run's result (D15). A project note this sync stored is queued for the team, one it emptied as a
  // removal (D2): the push needs no person.
  if (res.total && !host.memoryScope) await host._queueTeamMemory(res, dirs);
  // A defragment run's rules copy carries what this sync stored, for its next execution (I6). Non-destructive and
  // per-file atomic, so a Task sub-agent spawning right now never reads a torn file; never touches the sentinel. An
  // ordinary run's rules copy keeps the frozen set (I2): a refresh would load the run's own notes, every role note and
  // a mid-run Chat write into each later agent. The writable copy keeps what the run wrote — its baseline stays valid.
  if (res.total && host.memoryScope && host.memory && host.memory.mount === mount && host.memory.rules) {
    try {
      // the rules copy lives in the cwd: a Folder copy swapped for a link is never written through
      if (host.workMode === 'folder' && !(await host._folderCopyIntact())) throw new Error(`the run's copy is not the run's own folder: ${host.runCwd}`);
      const { failed: stale } = await withStoreLock(memoryRoot(), () => refreshMount({ root: memoryRoot(), base: host.runCwd, mount: host.memory.rules, dirs, ownSource: source, onError: (p, err) => host._memoryReadWarn(p, err) }));
      if (stale.length) host._log('memory', 'warn', `memory: the rules copy could not be refreshed for ${stale.join(', ')}; the next agent loads the previous text`);
    } catch (err) {
      host._log('memory', 'warn', `memory: the rules copy could not be refreshed: ${err?.message || err}`);
    }
  }
  await host._recordMemoryUsage({ res, dirs, executionId });
  if (host.memory && host.memory.mount === mount) await host._writeMemoryLedger();
  return res;
}

/** Whether this run's spawns carry the InstructionsLoaded counting hook (U3): a rules copy with a note that has
 *  `paths:`, never on a defragment run. Read at mount and after a sync that changed notes — never per spawn. */
export async function memoryScoped(host, rules) {
  if (host.memoryScope || !rules) return false;
  try { return await rulesHaveScopedNote(rules); } catch { return false; }
}

/** The InstructionsLoaded hook file of one execution, or null (no scoped note mounted, or a defragment run). */
export function memoryLoadLogFor(host, executionId) {
  return host.memory?.scoped && !host.memoryScope && executionId && host.pipeline?.dir ? memoryLoadLogPath(host.pipeline.dir, executionId) : null;
}

/** Memory usage (memory-usage.mjs, U6): ONE merge per sync-back of what this execution did — its hook file's
 *  `path_glob_match` loads (hit), the note Reads seen in its tool events (read) and the notes this sync stored (edit),
 *  each at most once per note. `executionId` null drains every execution (the run-end and resume syncs). A defragment
 *  run records nothing, and its bookkeeping is dropped. Best-effort: a failure is one debug line, the tally is lost. */
export async function recordUsageOfSync(host, { res, dirs, executionId }) {
  const pending = executionId == null ? [...host._memoryUsage.values()] : [host._memoryUsage.get(executionId)].filter(Boolean);
  if (executionId == null) host._memoryUsage.clear(); else host._memoryUsage.delete(executionId);
  const tally = createUsageTally();
  try {
    await drainMemoryLoads(host.pipeline?.dir, executionId, dirs, tally);   // always: the file goes either way
    if (host.memoryScope) return;
    for (const t of pending) for (const e of t.events()) tally.add(e, e.signal);
    for (const r of [...(res?.added || []), ...(res?.modified || [])]) tally.add(noteOfMemoryRel(`${r.scope}/${r.name}.md`, dirs), 'edit');
    if (tally.size) await recordMemoryUsage(tally.events());
  } catch (err) {
    host._log('memory', 'debug', `memory usage not recorded: ${err?.message || err}`);
  }
}

/** C9: put the read-only rules copy back to the frozen set (memory-sync restoreRulesCopy) and answer what was put back
 *  as failed writes `[{ scope, name, reason }]` (`scope` = the folder's rel). The copy lives in the cwd, so it is never
 *  written through a Folder copy swapped for a link, nor in any work mode through a `.claude` or `.claude/rules` an agent
 *  swapped for a link or a file, before or during the put-back (restoreRulesCopy reaches every folder from the cwd down
 *  without following a link): a refusal, like a throw, is one warn line and nothing is put back. A copy that is gone is
 *  made again; an entry that cannot be put back is one warn line, and the rest is still put back. Never touches the
 *  store. */
export async function putBackRulesCopy(host) {
  try {
    if (host.workMode === 'folder' && !(await host._folderCopyIntact())) throw new Error(`the run's copy is not the run's own folder: ${host.runCwd}`);
    if (!host.runCwd) throw new Error('no run cwd');
    const back = await restoreRulesCopy({ entries: host.memory.entries, cwd: host.runCwd,
      onError: (p, err) => host._log('memory', 'warn', `memory: the read-only copy could not be put back at ${p}: ${err?.code || err?.message || err}`) })
      .catch((err) => {
        if (err?.code !== 'ENOTDIR') throw err;
        throw new Error(`${MEMORY_RULES_REL} in ${host.workMode === 'none' ? 'work/' : 'the run\'s folder'} is not the run's own folder`);
      });
    return back.map((r) => ({ scope: r.rel, name: r.name, reason: RULES_COPY_PUT_BACK }));
  } catch (err) {
    host._log('memory', 'warn', `memory: the read-only copy was not checked or put back: ${err?.message || err}`);
    return [];
  }
}

/** Bump the `.state` counters of every scope a failed write named (memory-write-split design D9).
 *  A write beside the scope dirs (`scope: ''`, or a rel that is not mounted) is reported but counted
 *  against no scope. `dirs`: the sync's own (the resume sync runs before host.memory is set). Best-effort: a counter
 *  that cannot be written is a warn line, never a throw. */
export async function recordFailedWrites(host, failed, now, dirs = host.memory?.dirs) {
  if (!failed.length || !dirs) return;
  const byRel = new Map();
  for (const f of failed) if (f.scope) byRel.set(f.scope, (byRel.get(f.scope) || 0) + 1);
  for (const [rel, n] of byRel) {
    const d = dirs.find((x) => x.rel === rel);
    if (!d) continue;
    try {
      await withStoreLock(memoryRoot(), async () => {
        const st = await readScopeState(memoryRoot(), d.scope);
        await bumpScopeState(memoryRoot(), d.scope, { failedWrites: (Number(st.failedWrites) || 0) + n, lastFailedAt: now, lastFailedRunId: host.pipeline.id });
      });
    } catch (err) {
      host._log('memory', 'warn', `memory: failed-write counter not updated for ${rel}: ${err?.message || err}`);
    }
  }
}

/** Classify a tool call's target: `{ id, where, scope, name }` when it sits under the writable copy
 *  (`where: 'memory'`) or the read-only rules copy (`where: 'rules'`), else null. `scope` is the
 *  mounted rel the path starts with, else its dirname inside the copy ('' at the copy's root) — a
 *  write beside the scope dirs is still reported. Relative paths resolve against the run cwd, which
 *  is every spawn's cwd. */
export function memoryWriteKey(host, p) {
  if (typeof p !== 'string' || !p || !host.memory) return null;
  const abs = resolve(host.runCwd || host.workDir || host.projectDir, p);
  for (const [where, base] of [['memory', host.memory.mount], ['rules', host.memory.rules]]) {
    if (!base || !(abs === base || abs.startsWith(base + sep))) continue;
    const rel = relative(base, abs).split(sep).join('/');
    const d = host.memory.dirs.find((x) => rel === x.rel || rel.startsWith(`${x.rel}/`));
    const dn = dirname(rel);
    return { id: `${where}:${rel}`, where, rel, scope: d ? d.rel : (dn === '.' ? '' : dn), name: basename(rel).replace(/\.md$/i, '') };
  }
  return null;
}

export function trackMemoryCalls(host, calls, attr) {
  if (!host.memory) return;
  const exec = attr?.executionId ?? '(no execution)';
  for (const c of calls) {
    if (MEMORY_READ_TOOLS.has(c.name) && !host.memoryScope) {
      const key = host._memoryWriteKey(c.input?.file_path || c.input?.path);
      const ref = key && noteOfMemoryRel(key.rel, host.memory.dirs);
      if (ref) {
        if (!host._memoryUsage.has(exec)) host._memoryUsage.set(exec, createUsageTally());
        host._memoryUsage.get(exec).add(ref, 'read');
      }
      continue;
    }
    if (!MEMORY_WRITE_TOOLS.has(c.name) || typeof c.toolUseId !== 'string') continue;
    const key = host._memoryWriteKey(c.input?.file_path || c.input?.path || c.input?.notebook_path);
    if (!key) continue;
    const rec = host._memoryWrites.get(exec) || { calls: new Map(), last: new Map() };
    rec.calls.set(c.toolUseId, key);
    host._memoryWrites.set(exec, rec);
  }
}

export function trackMemoryResults(host, results, attr) {
  if (!host.memory) return;
  const exec = attr?.executionId ?? '(no execution)';
  for (const r of results) {
    if (typeof r.toolUseId !== 'string') continue;
    const rec = host._memoryWrites.get(exec);
    const key = rec?.calls.get(r.toolUseId);
    if (!key) continue;
    // 400: the CLI's refusal quotes the absolute path and ends with the cause ("… which is a
    // sensitive file.") — a deep run-root path must not clip the cause away.
    rec.last.set(key.id, { ...key, ok: !r.isError, reason: r.isError ? clip(toolResultText(r), 400) : '' });
  }
}

/** The keys whose LAST write outcome in `executionId` was an error, as `[{ scope, name, reason }]`
 *  (a retry that succeeded clears the failure); that execution's bookkeeping is dropped. `null`
 *  drains EVERY pending execution — the run-end sync, so an execution the run never finished
 *  (stop, error) still reports (design D13). A rules-copy write names its own cause first. */
export function takeFailedMemoryWrites(host, executionId) {
  const recs = executionId == null ? [...host._memoryWrites.values()] : [host._memoryWrites.get(executionId)].filter(Boolean);
  if (executionId == null) host._memoryWrites.clear(); else host._memoryWrites.delete(executionId);
  const out = [];
  for (const rec of recs) for (const v of rec.last.values()) {
    if (v.ok) continue;
    out.push({ scope: v.scope, name: v.name, reason: v.where === 'rules' ? `written into the read-only rules copy: ${v.reason}` : v.reason });
  }
  return out;
}

/** `{ mount, rules, dirs, baseline, changes }` — best-effort, atomic (fs-atomic.mjs). */
export async function writeMemoryLedger(host, { neutralised = false } = {}) {
  if (!host.pipeline?.dir || (!host.memory && !neutralised)) return;
  const file = host._memoryLedgerPath();
  // `neutralised` (after a mount failure) keeps the change history but writes no dirs and
  // no baseline, so a later resume has nothing stale to diff against (a missing mount dir
  // must never read as "the run deleted every file").
  const payload = neutralised
    ? { mount: null, rules: null, dirs: [], baseline: {}, changes: host.memoryChanges }
    : { mount: host.memory.mount, rules: host.memory.rules, dirs: host.memory.dirs, baseline: host.memory.baseline, changes: host.memoryChanges,
      ...(host.memory.manifest ? { loaded: host.memory.manifest } : {}) };
  try { await writeFileAtomic(file, `${JSON.stringify(payload, null, 2)}\n`); }
  catch (err) { host._log('memory', 'warn', `memory ledger not written: ${err?.message || err}`); }
}

/** The `## Memory health` section a defragment run appends to its task document: the reasons the
 *  scope is flagged and the budgets a finished defragment must meet — read from the STORE (what
 *  Settings → Memory shows), which the mount mirrors at this point. '' on every other run.
 *  Best-effort: a store read failure costs the agent its brief, never the run. */
export async function defragBrief(host) {
  if (!host.memoryScope || !host.memory?.dirs?.length) return '';
  try {
    const caps = memoryCaps(host._settingsScope());
    const { health } = await memoryScopeReport(memoryRoot(), host.memory.dirs[0].scope, caps, { onError: (p, err) => host._memoryReadWarn(p, err) });
    return renderDefragBrief(health, caps);
  } catch (err) {
    host._log('memory', 'warn', `memory: the defragment brief could not be built: ${err?.message || err}`);
    return '';
  }
}

/** A finished defragment run resets the scope's counters (spec §5, §7): called on the `done`
 *  arms only, after _buildResults' final sync. `host.memory.dirs[0]` is the one mounted scope.
 *  Amendment B31: a run whose ledger holds ANY rejected write did not produce the scope the
 *  agent intended — leave the counters alone (health stays `due`) and say so, loudly.
 *  `withStoreLock` is a per-process promise chain: it serialises this stamp against this
 *  process's own syncs only, not against another worca process. */
export async function stampDefrag(host) {
  if (!host.memoryScope || !host.memory?.dirs?.length) return;
  const d = host.memory.dirs[0];
  const { rejected } = memoryTotals(host.memoryChanges);
  if (rejected) {
    host._log('memory', 'warn', `Memory: ${d.label}: ${rejected} write(s) were rejected during this defragment; counters NOT reset (see the rejections above)`);
    await appendAudit(host.pipeline.dir, `Memory: ${d.label} defragment finished with ${rejected} rejected write(s); counters not reset.`);
    return;
  }
  const now = new Date().toISOString();
  try {
    await withStoreLock(memoryRoot(), () => bumpScopeState(memoryRoot(), d.scope, { lastDefragAt: now, lastDefragRunId: host.pipeline.id, writesSinceDefrag: 0, failedWrites: 0, lastFailedAt: null, lastFailedRunId: null }));
    host._log('memory', 'info', `Memory: ${d.label} defragmented; write counter reset`);
    await appendAudit(host.pipeline.dir, `Memory: ${d.label} defragmented by this run.`);
  } catch (err) {
    host._log('memory', 'warn', `memory: defrag stamp failed: ${err?.message || err}`);
  }
}

/** The run-summary shape (§6). null when nothing changed, so results.json is unchanged for such runs. */
export function memorySummary(host) {
  if (!host.memoryChanges.length) return null;
  return { changes: host.memoryChanges, totals: memoryTotals(host.memoryChanges) };
}

/** C7: a sync with no state frame after it (the run end, an error pause) sends one, but only when it grew the ledger
 *  (`before` is its length before that sync): a run that changed nothing at its end sends no second terminal frame. */
export function memoryFrame(host, before) {
  if (host.memoryChanges.length > before) host._emit('state', host.getState());
}
