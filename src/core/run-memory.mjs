import { join, relative, resolve, sep, dirname, basename } from 'node:path';
import { existsSync } from 'node:fs';
import { isTestPipeline } from './runs/run-rows.mjs';
import { appendAudit } from './runs/run-record.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { isWithin, ownSpellingsOf } from './fs-scope.mjs';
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
  noteBytesIndex, MEMORY_LOADS_FILE, MEMORY_LOADS_KIND,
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
import { recordArtifact } from './runs/artifact-index.mjs';
import { realDirsBelow } from './run-context.mjs';
import {
  ENGINE_PROJECT_FILES, ALL_PROJECT_FILES, projectFileState, removableEntry, worcaOwnsProjectFile,
} from './engines/project-files.mjs';
import { clip } from './run-text.mjs';
import { isObj } from '../shared/is.mjs';

const MEMORY_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

const MEMORY_READ_TOOLS = new Set(['Read']);

// Why: A lock found busy once is likely planted or stale: later drains wait briefly, and still count without retaining.
const MEMORY_LOADS_BUSY_LOCK_MS = 250;

const RULES_COPY_PUT_BACK = 'changed in the read-only copy and put back; write into the memory directories instead';

function toolResultText(result) {
  const c = result?.content;
  const raw = typeof c === 'string' ? c
    : Array.isArray(c) ? (c.find((x) => x?.type === 'text' && typeof x.text === 'string')?.text || '') : '';
  return raw.replace(/<\/?tool_use_error>/g, '').trim();
}

export function memoryLedgerPath(host) { return join(host.pipeline.dir, 'memory.json'); }

// Why: An agent can write memory.json: taken at its word, a sync could read
// any folder and write into another project's notes.
export async function checkedMemoryLedger(host, { cwd, mount, dirs }) {
  let ledger;
  try { ledger = JSON.parse(await readRegularText(host._memoryLedgerPath())); } catch { return null; }
  if (!isObj(ledger) || !isObj(ledger.baseline) || !Array.isArray(ledger.dirs)) return null;
  const named = new Set(ledger.dirs.filter((d) => typeof d?.rel === 'string').map((d) => d.rel));
  const kept = dirs.filter((d) => named.has(d.rel));
  const own = new Set(dirs.map((d) => d.rel));
  const dropped = [...named].filter((rel) => !own.has(rel));
  for (const rel of dropped) host._memoryWarn(`memory: memory.json names ${rel}, which this run does not mount; ignored`);
  const keptRels = new Set(kept.map((d) => d.rel));
  const relOf = (key) => { const i = key.lastIndexOf('/'); return i > 0 ? key.slice(0, i) : null; };
  const baseline = Object.fromEntries(Object.entries(ledger.baseline).filter(([key]) => keptRels.has(relOf(key))));
  const rules = cwd ? memoryRulesPath(cwd) : null;
  const legacyMount = !!rules && ledger.mount === rules && existsSync(rules) && await realDirsBelow(cwd, MEMORY_RULES_REL);
  return { mount: legacyMount ? rules : mount, legacyMount, dirs: kept, dropped, baseline, changes: Array.isArray(ledger.changes) ? ledger.changes.filter(isObj) : [],
    ...(ledger.loaded !== undefined ? { loaded: ledger.loaded } : {}) };
}

export async function reattachMemoryForStop(host) {
  if (!host.pipeline?.dir) return;
  const cwd = host.runCwd || null;
  const dirs = mountDirs({ members: host.members, isWorkspace: host.isWorkspace, memoryScope: host.memoryScope });
  const ledger = await host._checkedMemoryLedger({ cwd, mount: memoryWorkPath(host.pipeline.dir), dirs });
  host._memoryLedgerLoaded = ledger?.loaded ?? null;
  if (!ledger) return;
  const scope = (host.runRoot && cwd === host.runRoot) ? 'runRoot'
    : ([...host.workDirs.entries()].find(([, d]) => d === cwd)?.[0] ?? null);
  if (scope) await host._registerMemoryMount(scope);
  host.memoryChanges = ledger.changes;
  host.state.memory = host.memorySummary();
  host.memory = { root: memoryRoot(), mount: ledger.mount, rules: null, dirs: ledger.dirs, baseline: ledger.baseline };
}

export async function mountRunMemory(host, { resume = false } = {}) {
  if (!host.pipeline?.dir) return;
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
    if (host.memoryScope) {
      await appendAudit(host.pipeline.dir, `Memory: not mounted (${why}); a defragment run cannot continue.`);
      throw new Error(`memory not mounted: ${why}`);
    }
    host._log('memory', 'warn', `memory not mounted: ${why}; this run's agents see no memory and their memory writes are not captured`);
    await appendAudit(host.pipeline.dir, `Memory: not mounted (${why}).`);
  }
}

export async function mountRunMemoryUnguarded(host, { resume }) {
  const root = memoryRoot();
  const cwd = host.runCwd || null;
  if (!cwd || (cwd === host.projectDir && host.workMode !== 'none')) throw new Error('no run cwd to mount into');
  if (!host.pipeline?.dir) throw new Error('no pipeline dir for the writable memory copy');
  const rules = memoryRulesPath(cwd);
  if (host.workMode === 'none' && !(await realDirsBelow(cwd, MEMORY_RULES_REL))) throw new Error(`${MEMORY_RULES_REL} in work/ is not the run's own folder`);
  const mount = memoryWorkPath(host.pipeline.dir);
  const scope = (host.runRoot && cwd === host.runRoot) ? 'runRoot'
    : ([...host.workDirs.entries()].find(([, d]) => d === cwd)?.[0] ?? null);
  if (!scope) throw new Error(`run cwd ${cwd} is neither the run root nor a member checkout`);
  const dirs = mountDirs({ members: host.members, isWorkspace: host.isWorkspace, memoryScope: host.memoryScope });
  const onError = (p, err) => host._memoryReadWarn(p, err);
  let keep = null;
  if (resume) {
    const ledger = await host._checkedMemoryLedger({ cwd, mount, dirs });
    host._memoryLedgerLoaded = ledger?.loaded ?? null;
    let synced = null;
    if (ledger) {
      host.memoryChanges = ledger.changes;
      host.state.memory = host.memorySummary();
      const prev = ledger.mount;
      try {
        synced = await host._syncMemoryWith({ mount: prev, dirs: ledger.dirs, baseline: ledger.baseline, nodeId: 'resume', executionId: null, agentKey: null, label: 'the interrupted execution' });
      } catch (err) {
        host._log('memory', 'warn', `memory: the interrupted execution's writes could not be synced (${err?.message || err}); keeping the previous mount`);
        host.memory = { root, mount: prev, rules: null, dirs: ledger.dirs, baseline: ledger.baseline };
        host.state.memoryMount = prev; host.state.memoryRules = null;
        await host._registerMemoryMount(scope);
        host._refreshMemoryBlock();
        return;
      }
    }
    keep = await host._resumeKeep({ ledger, synced, mount, dirs });
  }
  if (scope !== 'runRoot' && host._memberWorkMode(scope) !== 'git') {
    const manifest = host._memberWorkMode(scope) === 'folder' ? await readFolderManifest(host._folderFilesFor(scope).manifest) : null;
    if (manifest && manifestHas(manifest, MEMORY_RULES_REL)) throw new Error(`the folder has its own ${MEMORY_RULES_REL}; rename it`);
  } else if (scope !== 'runRoot') {
    // Why: Without icase a repo that tracks `.Claude/rules/worca` loses those files on a case-insensitive disk.
    const tracked = await host._git(['ls-files', '--', `:(icase)${MEMORY_RULES_REL}`], { cwd });
    if (!tracked.ok) throw new Error(`cannot tell whether the checkout tracks ${MEMORY_RULES_REL} (git ls-files: ${tracked.stderr.trim() || `exit ${tracked.code}`})`);
    if (tracked.stdout.trim()) throw new Error(`the checkout tracks ${MEMORY_RULES_REL}; untrack it${host.memoryScope ? ' (or start the defragment from another project)' : ''}`);
  }
  await host._registerMemoryMount(scope);
  if (!host.memoryScope) { await host._mountFrozenMemory({ root, mount, rules, dirs, onError, keep, scope }); return; }

  await host._refreshTeamMemory(dirs);
  const plans = host.memoryScope ? new Map() : await memoryLoadPlans(dirs);
  const loadDirs = loadFilteredDirs(dirs, plans);
  const ownSource = host._memorySource();
  const m = await mountMemory({ root, mount, dirs: loadDirs, onError, ownSource });
  await host._inRulesFolder(cwd, scope, (within) => mountMemory({ root, mount: rules, dirs: loadDirs, onError, gitIgnore: true, ownSource, within }));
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

// Why: The old copy is removed first: through a link an agent planted on the way it would delete files elsewhere.
export async function inRulesFolder(host, cwd, scope, fn) {
  const folder = await mountFolder(cwd, MEMORY_RULES_REL, { links: scope === 'runRoot' ? false : host._mountLinks(scope), create: true });
  if (!folder) throw new Error(`the run's cwd ${cwd} is missing`);
  host._rulesIn = scope;
  try { return await fn(folder); } finally { await folder.close(); host._noteMounts(scope, { only: MEMORY_RULES_REL }); }
}

export async function mountFrozenMemory(host, { root, mount, rules, dirs, onError, scope, keep = null }) {
  const loaded = memoryLoadedPath(host.pipeline.dir);
  const resumed = existsSync(loaded);
  if (!resumed) {
    await host._refreshTeamMemory(dirs);
    const plans = await memoryLoadPlans(dirs);
    const loadDirs = loadFilteredDirs(dirs, plans);
    await mountMemory({ root, mount: loaded, dirs: loadDirs, onError });
    await host._mountTeamDirs(loaded, dirs, plans);
    for (const d of loadDirs) if (d.only) {
      const hidden = (await listMemory(root, d.scope).catch(() => [])).length - d.only.size;
      if (hidden > 0) host._log('memory', 'info', `team memory: ${d.label} loads team notes only: ${hidden} local note(s) not loaded`);
    }
  }
  const entries = await readFrozenSet(loaded, { onError });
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

export async function resumeKeep(host, { ledger, synced, mount, dirs }) {
  if (!host._ordinaryLocalRun()) return null;
  const loaded = existsSync(memoryLoadedPath(host.pipeline.dir));
  let why = !ledger ? 'no usable memory.json'
    : ledger.legacyMount ? 'the run was paused before the write split'
      : !loaded ? 'memory-loaded is missing'
        : (ledger.dropped.length || ledger.dirs.length !== dirs.length) ? 'memory.json does not name exactly the run\'s scopes'
          : null;
  for (const d of why ? [] : dirs) {
    const dir = join(mount, ...d.rel.split('/'));
    if (!existsSync(dir) || !(await realDirsBelow(host.pipeline.dir, relative(host.pipeline.dir, dir)))) { why = `the scope folder ${d.rel} is missing from the writable copy or not a folder`; break; }
  }
  if (!why) return { baseline: synced.baseline };
  if (ledger || loaded) host._log('memory', 'warn', `memory: the resume rebuilt the writable copy from the set this run started with (${why}); it no longer holds what the run stored`);
  return null;
}

export function memoryStepRecord(host, role) {
  if (host.memoryOff) return { mode: 'off' };
  const m = host.memory;
  if (!m?.manifest) return null;
  const key = String(role || '').toLowerCase();
  const roleNotes = key ? m.entries.filter((e) => e.roles.includes(key)).map((e) => e.path) : [];
  return { mode: 'frozen', set: m.manifest.set, files: m.entries.filter((e) => !e.roles.length).length, ...(roleNotes.length ? { roleNotes } : {}) };
}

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

export async function registerMemoryMount(host, scope) {
  const map = { ...(host.injectedPaths || {}) };
  map[scope] = [...(map[scope] || []).filter((e) => e?.kind !== 'memory'), { ...MEMORY_INJECTED_ENTRY }];
  host.injectedPaths = map;
  if (host.runRoot) await updateRunManifest(host.runRoot, { injectedPaths: map }).catch(() => {});
}

export async function registerEngineConfig(host) {
  const cwd = host.runCwd || null;
  if (!cwd || (cwd === host.projectDir && host.workMode !== 'none')) return;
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

export function injectedFor(host, key, dir = null) {
  const entries = host.injectedPaths?.[key] ?? [];
  if (!Array.isArray(entries)) return [];
  const base = dir || (key === 'runRoot' ? host.runRoot : host.workDirs?.get(key)) || null;
  return entries.filter((e) => (!base || removableEntry(base, e)) && !(e?.path && base && host._leadsElsewhere(key, e, base)));
}

export function engineConfigState(host, dir, { ignoreAbort = false } = {}) {
  return projectFileState((args) => host._git(args, { cwd: dir, ignoreAbort }), dir);
}

export function refreshMemoryBlock(host) {
  host._memoryBlocks = null;
  if (!host.memory) { host.memoryBlock = ''; return; }
  host.memoryBlock = host._renderMemoryBlock(host.claude.engine);
}

export function renderBlock(host, engine) {
  const teamDir = host.memory.rules && (host.memory.team || []).some((t) => t.count > 0) ? join(host.memory.rules, 'team') : null;
  return renderMemoryBlock(host.memory.dirs.map((d) => ({ label: d.label, dir: join(host.memory.mount, d.rel) })), { engine, teamDir, direct: !!host.memoryScope, local: host._ordinaryLocalRun() });
}

export function memoryReadWarn(host, p, err) {
  if (err?.code === 'ENAME') host._memoryWarn(`memory: ignored ${p} (invalid name; not a memory file)`);
  else host._memoryWarn(`memory: cannot read ${p}: ${err?.code || err?.message || err}`);
}

export function memoryWarn(host, text) {
  if (host._memoryWarned.has(text)) return;
  host._memoryWarned.add(text);
  host._log('memory', 'warn', text);
}

export function syncMemory(host, nc, ctx) {
  if (!host.memory) return Promise.resolve(null);
  const job = async () => {
    if (!host.memory) return null;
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

export async function refreshTeamMemory(host, dirs) {
  if (host.memoryScope) return;
  const on = dirs.filter((d) => d.scope?.kind === 'project' && isTeamMemoryOn(d.scope.projectKey));
  await Promise.all(on.map(async (d) => {
    const key = d.scope.projectKey;
    try {
      const r = await refreshTeamLayerWithin(key, { projectDir: host.memberByKey.get(key)?.projectDir || null });
      if (r?.timedOut) host._log('memory', 'warn', `team memory: ${d.label} is still fetching; this run loads the last fetched team notes`);
      else if (r?.error) host._log('memory', 'warn', `team memory: ${d.label} could not be fetched (${r.error}); this run loads the last fetched team notes`);
      if (r?.followed?.length) host._log('memory', 'info', `team memory: ${d.label} followed the team for ${r.followed.map((n) => `${n}.md`).join(', ')}`);
      if (r?.removed?.length) host._log('memory', 'info', `team memory: ${d.label}: removed ${r.removed.map((n) => `${n}.md`).join(', ')} here too: a teammate deleted ${r.removed.length === 1 ? 'it' : 'them'} from the team`);
      if (r?.untracked?.length) host._log('memory', 'info', `team memory: ${d.label}: ${r.untracked.map((n) => `${n}.md`).join(', ')} no longer on the team branch (it was started again): kept as local notes`);
    } catch (err) {
      host._log('memory', 'warn', `team memory: ${d.label} could not be refreshed: ${err?.message || err}`);
    }
  }));
}

export async function mountTeamDirs(host, rules, dirs, plans) {
  try { return await mountTeamLayer({ rules, dirs, plans }); }
  catch (err) { host._log('memory', 'warn', `team memory: team notes not mounted: ${err?.message || err}`); return null; }
}

export async function queueTeamMemory(host, res, dirs) {
  for (const [key, names] of teamChangesFromSync(res, dirs)) {
    try {
      const q = await queueTeamChanges(key, names, { source: `run:${host.pipeline.id}` });
      if (q.skipped) continue;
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

// Why: A sandbox agent may act on an attacker's text: not held, its notes would load into every later run.
export function memorySource(host) {
  if (host.execEnvKind !== 'local') return `${SANDBOX_SOURCE_PREFIX}${host.pipeline.id}`;
  return `${host.memoryScope ? 'defrag' : 'run'}:${host.pipeline.id}`;
}

export function memoryDirect(host) { return !!host.memoryScope || host.execEnvKind === 'local'; }

export function ordinaryLocalRun(host) { return !host.memoryScope && host.execEnvKind === 'local'; }

export async function proposeMemoryWith(host, { mount, dirs, baseline, nodeId, executionId, agentKey, label, failed = [], manifest = null }) {
  const now = new Date().toISOString();
  const entries = host.memory?.mount === mount && host.memory.entries ? host.memory.entries
    : await readFrozenSet(memoryLoadedPath(host.pipeline.dir), { onError: (p, err) => host._memoryReadWarn(p, err) });
  const res = await captureProposals({ root: memoryRoot(), runId: host.pipeline.id, mount, dirs, baseline, entries, executionId, agentKey, now,
    onWarn: (w) => host._log('memory', 'warn', w) });
  if (res.proposed.length || res.rejected.length || failed.length) {
    host.memoryChanges.push({ executionId, nodeId, agentKey, at: now, added: [], modified: [], deleted: [], proposed: res.proposed, rejected: res.rejected, failed });
    host.state.memory = host.memorySummary();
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
  await host._recordMemoryUsage({ res: null, dirs, executionId, nodeId, agentKey, manifest });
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
    prepare: teamClientText,
  });
  if (host.memory && host.memory.mount === mount) host.memory.baseline = res.baseline;
  const putBack = host._ordinaryLocalRun() && host.memory && host.memory.mount === mount && host.memory.rules && host.memory.entries
    ? await host._putBackRulesCopy() : [];
  const failed = [...(o.failed || []), ...putBack];
  const refused = host._ordinaryLocalRun() ? res.rejected : [];
  if (res.total || res.rejected.length || failed.length) {
    host.memoryChanges.push({
      executionId, nodeId, agentKey, at: now,
      added: res.added, modified: res.modified, deleted: res.deleted, rejected: res.rejected, failed,
    });
    host.state.memory = host.memorySummary();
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
    for (const r of failed) host._log('memory', 'warn', `memory: ${name(r)} written by ${label} never reached the store: ${r.reason}`, { nodeId, executionId });
    for (const r of refused) host._log('memory', 'warn', `memory: ${name(r)} written by ${label} was refused by the store: ${r.reason}`, { nodeId, executionId });
    await appendAudit(host.pipeline.dir, `${head}: ${details.join('; ')}${held}`);
    await host._recordFailedWrites([...failed, ...refused], now, dirs);
  }
  if (res.total && !host.memoryScope) await host._queueTeamMemory(res, dirs);
  if (res.total && host.memoryScope && host.memory && host.memory.mount === mount && host.memory.rules) {
    try {
      // Why: An agent can swap the run's folder for a link: the notes would then be written outside the run.
      if (host.workMode === 'folder' && !(await host._folderCopyIntact())) throw new Error(`the run's copy is not the run's own folder: ${host.runCwd}`);
      const { failed: stale } = await withStoreLock(memoryRoot(), () => refreshMount({ root: memoryRoot(), base: host.runCwd, mount: host.memory.rules, dirs, ownSource: source, onError: (p, err) => host._memoryReadWarn(p, err) }));
      if (stale.length) host._log('memory', 'warn', `memory: the rules copy could not be refreshed for ${stale.join(', ')}; the next agent loads the previous text`);
    } catch (err) {
      host._log('memory', 'warn', `memory: the rules copy could not be refreshed: ${err?.message || err}`);
    }
  }
  await host._recordMemoryUsage({ res, dirs, executionId, nodeId, agentKey, manifest: o.manifest ?? null });
  if (host.memory && host.memory.mount === mount) await host._writeMemoryLedger();
  return res;
}

export async function memoryScoped(host, rules) {
  if (host.memoryScope || !rules) return false;
  try { return await rulesHaveScopedNote(rules); } catch { return false; }
}

export function memoryLoadLogFor(host, executionId) {
  return host.memory?.scoped && !host.memoryScope && executionId && host.pipeline?.dir ? memoryLoadLogPath(host.pipeline.dir, executionId) : null;
}

// Why: The drain runs on its own: its failure loses only the hook file's hits, never this sync's reads and edits.
// Retention (memory-loads.ndjson) never changes what is counted.
export async function recordUsageOfSync(host, { res, dirs, executionId, nodeId = null, agentKey = null, manifest = null }) {
  const pending = executionId == null ? [...host._memoryUsage.values()] : [host._memoryUsage.get(executionId)].filter(Boolean);
  if (executionId == null) host._memoryUsage.clear(); else host._memoryUsage.delete(executionId);
  const tally = createUsageTally();
  try {
    const retain = !host.memoryScope && host.pipeline?.id ? host._memoryLoadsRetain({ executionId, nodeId, agentKey, manifest }) : null;
    const drained = await drainMemoryLoads(host.pipeline?.dir, executionId, dirs, tally, {
      ...(retain ? { retain } : {}), ...(host._memoryLoads.lockBusy ? { lockTimeoutMs: MEMORY_LOADS_BUSY_LOCK_MS } : {}),
    });
    if (drained?.lockBusy) host._memoryLoads.lockBusy = true;
    if (retain) host._noteMemoryLoadsDrain(executionId, drained);
  } catch (err) {
    host._log('memory', 'debug', `memory loads not drained: ${err?.message || err}`);
  }
  try {
    if (host.memoryScope) return;
    for (const t of pending) for (const e of t.events()) tally.add(e, e.signal);
    for (const r of [...(res?.added || []), ...(res?.modified || [])]) tally.add(noteOfMemoryRel(`${r.scope}/${r.name}.md`, dirs), 'edit');
    if (tally.size) await recordMemoryUsage(tally.events());
  } catch (err) {
    host._log('memory', 'debug', `memory usage not recorded: ${err?.message || err}`);
  }
}

export function memoryLoadsRetain(host, { executionId, nodeId, agentKey, manifest }) {
  const frozen = manifest ?? host.memory?.manifest ?? null;
  const source = frozen ?? host._memoryLedgerLoaded ?? null;
  const drain = executionId != null ? 'execution' : nodeId === 'resume' ? 'resume' : 'run-end';
  // Why: A hook file is named after its execution; a name two ids share resolves to none.
  const executions = new Map();
  for (const s of host.state?.steps || []) {
    if (typeof s?.executionId !== 'string' || !s.executionId) continue;
    const base = basename(memoryLoadLogPath(host.pipeline.dir, s.executionId)).replace(/\.jsonl$/, '');
    const known = executions.get(base);
    if (known === undefined) executions.set(base, { executionId: s.executionId, nodeId: s.nodeId ?? null, role: s.agentKey ?? null });
    else if (known && known.executionId !== s.executionId) executions.set(base, null);
  }
  return {
    bytes: noteBytesIndex(source), bytesFrom: frozen ? 'frozen-set' : source ? 'ledger' : 'unknown', executions,
    ...(executionId != null ? { execution: { executionId, nodeId, role: agentKey } } : {}),
    drain, hook: executionId != null ? !!host._memoryLoadLogFor(executionId) : null, execEnv: host.execEnvKind || 'local',
    ...(drain === 'resume' ? {} : { drainedExecutions: host._memoryLoads.drained }),
    onAppended: () => {
      if (host._memoryLoads.indexed) return;
      recordArtifact(host.pipeline.id, MEMORY_LOADS_KIND, MEMORY_LOADS_FILE);
      host._memoryLoads.indexed = true;
    },
  };
}

export function noteMemoryLoadsDrain(host, executionId, drained) {
  if (executionId != null) host._memoryLoads.drained.add(executionId);
  const err = drained?.retainError;
  if (err && !host._memoryLoads.errors.has(err)) {
    host._memoryLoads.errors.add(err);
    host._log('memory', 'debug', `memory loads not retained: ${err}`);
  }
  if (drained?.full && !host._memoryLoads.full) {
    host._memoryLoads.full = true;
    host._log('memory', 'info', `${MEMORY_LOADS_FILE} reached its size cap; further load rows are counted only`);
  }
}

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

export function memoryWriteKey(host, p) {
  if (typeof p !== 'string' || !p || !host.memory) return null;
  const abs = resolve(host.runCwd || host.workDir || host.projectDir, p);
  for (const [where, base] of [['memory', host.memory.mount], ['rules', host.memory.rules]]) {
    const at = base && ownSpellingsOf(base).find((b) => isWithin(abs, b));
    if (!at) continue;
    const rel = relative(at, abs).split(sep).join('/');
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
    rec.last.set(key.id, { ...key, ok: !r.isError, reason: r.isError ? clip(toolResultText(r), 400) : '' });
  }
}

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

export async function writeMemoryLedger(host, { neutralised = false } = {}) {
  if (!host.pipeline?.dir || (!host.memory && !neutralised)) return;
  const file = host._memoryLedgerPath();
  const payload = neutralised
    ? { mount: null, rules: null, dirs: [], baseline: {}, changes: host.memoryChanges }
    : { mount: host.memory.mount, rules: host.memory.rules, dirs: host.memory.dirs, baseline: host.memory.baseline, changes: host.memoryChanges,
      ...(host.memory.manifest ? { loaded: host.memory.manifest } : {}) };
  try { await writeFileAtomic(file, `${JSON.stringify(payload, null, 2)}\n`); }
  catch (err) { host._log('memory', 'warn', `memory ledger not written: ${err?.message || err}`); }
}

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

export function memorySummary(host) {
  if (!host.memoryChanges.length) return null;
  return { changes: host.memoryChanges, totals: memoryTotals(host.memoryChanges) };
}

export function memoryFrame(host, before) {
  if (host.memoryChanges.length > before) host._emit('state', host.getState());
}
