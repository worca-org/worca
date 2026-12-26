import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, realpath } from 'node:fs/promises';
import { appendAudit } from './runs/run-record.mjs';
import { slugify } from '../shared/slug.mjs';
import { readMountLinks } from './mount-folder.mjs';
import {
  worcaHome, getProjectByFolder, enclosingRepoOf, nestedInRepoMessage, worcaNestedRepoOf, worcaNestedRepoHint,
} from './projects.mjs';
import { runRootMode } from './settings.mjs';
import { writeRunManifest } from './run-manifest.mjs';
import { mapWithCap, fanoutCap } from './fanout.mjs';
import {
  resolveDefaultBranch, suggestBranchName, sanitizeBranchName, isValidSourceRef, listLocalBranches, commitOf,
  createWorktree, worktreeHead, reusedBranchBase,
} from './worktree.mjs';
import { writeReadinessSnapshot } from './repo-readiness/snapshot.mjs';
import { deriveBranchName, uniqueBranch } from './naming.mjs';
import { flagEnabled } from './flags.mjs';
import {
  isSafeBranchName, ensureLocalBranch, fetchRemote, INTERACTIVE_TIMEOUT_MS, syncBaseForRun,
} from './git-sync.mjs';
import { SYNC_EXECUTION_ID } from '../shared/graph/constants.mjs';
import { claimRunDir } from './agent-pool.mjs';
import { markTerminal, isTerminal } from './failure-policy.mjs';
import { seedNodeModules } from './dep-seed.mjs';
import { gaveNoAnswer, noAnswerError, unsaid } from './git-run.mjs';
import { errStreamAttr } from './run-text.mjs';

const twice = (ask) => (...args) => ask(...args).catch(() => ask(...args));
const validSource = twice(isValidSourceRef);
const localBranches = twice(listLocalBranches);

const syncsBase = (host, m, replay) => host.syncOpts.memberFor(m.projectKey).enabled && !replay
  && !host._isWorkspaceScan() && !host.memoryScope;

// Why: A resume never syncs: a pause here would start from the old base and get past onDiverged 'fail'.
const setupError = (host, members, err, replay) => (err.code === 'NO_ANSWER'
  && members.some((m) => host._memberWorkMode(m.projectKey) === 'git' && syncsBase(host, m, replay) && !host.state.branches[m.projectKey])
  ? markTerminal(new Error(`${err.message}. Start the run again.`, { cause: err })) : err);

export async function mountLinksOf(dir, projectDir) {
  const links = await readMountLinks(dir, { home: worcaHome(), projectDir });
  return Object.keys(links).length ? { mountLinks: links } : {};
}

export async function resolveSingleBranches(host, { replay = false, named = replay } = {}) {
  const source = host.branchOpts.source || (await resolveDefaultBranch(host.projectDir));
  const legacy = host.branchOpts.legacy === true || host.opts.workflowTest === true;
  const derived = !host.branchOpts.feature || host.branchOpts.suggested === true;
  const args = { prompt: host.pipeline.promptText, title: host.opts.title || null, pipelineId: host.pipeline.id };
  let featureRaw = legacy ? suggestBranchName(args)
    : host.branchOpts.feature
      ? sanitizeBranchName(host.branchOpts.feature)
      : deriveBranchName({ ...args, ticket: host.opts.source?.taskId || '', projectDir: host.projectDir });
  if (derived && !legacy && !named && flagEnabled('smartRunNaming')) {
    featureRaw = await uniqueBranch(host.projectDir, featureRaw, host.pipeline.id, localBranches);
  }
  return { source, featureRaw };
}

export async function setupRunRoot(host, { replay = false } = {}) {
  if (host.workMode === 'folder') return host._setupFolderRunRoot({ replay });
  if (host.workMode === 'none') return host._setupNoProjectRoot();
  host.state.branches = host.state.branches || {};
  if (replay) restoreBranchOpts(host);
  if (!host.branchOpts.sameAsSource
      && [host.state.branch, ...Object.values(host.state.branches)].some((b) => b && b.sameAsSource === true)) {
    host.branchOpts = { ...host.branchOpts, feature: null, sameAsSource: true };
  }
  const sameAsSource = host.branchOpts.sameAsSource === true && !host._isWorkspaceScan() && !host.memoryScope;
  // Why: The live setting here would split a resumed run over two run roots.
  if (!replay || !host._modeRecorded) host.runRootMode = runRootMode();
  if (host.members.some((m) => host._memberWorkMode(m.projectKey) === 'folder') && host.runRootMode !== 'detached') {
    host._log('worktree', 'info', 'folder run: the copy lives in the run root (run-root mode legacy ignored)');
    host.runRootMode = 'detached';
  }
  if (host.opts.workflowTest === true && host.runRootMode !== 'detached') {
    host._log('worktree', 'info', 'test try: the checkout lives in the run root (run-root mode legacy ignored)');
    host.runRootMode = 'detached';
  }
  host.state.runRootMode = host.runRootMode;
  const detached = host.runRootMode === 'detached';
  host.runRoot = detached ? join(worcaHome(), 'runs', host.pipeline.id) : null;
  const reposBase = detached ? join(host.runRoot, 'repos') : null;
  if (detached) {
    await mkdir(host.runRoot, { recursive: true });
    claimRunDir(host.runRoot);
    await mkdir(reposBase, { recursive: true });
  }

  host._log('worktree', 'info', `Resolving source/feature branches for ${host.members.length} member(s)…`);
  // Why: Throwing at once would leave a sibling's checkout that is still being made on disk, on no record.
  const setupFailures = [];
  const folderWarns = [];
  try {
    await mapWithCap(host.members, fanoutCap(), async (m) => {
      const kept = replay ? host.workDirs.get(m.projectKey) : null;
      if (kept && existsSync(kept)) {
        host._log('orchestrator', 'info', `setup replay: ${m.projectKey} keeps its checkout ${kept}`);
        return;
      }
      if (host._memberWorkMode(m.projectKey) === 'folder') {
        try {
          const rec = await host._setupFolderMember(m, { copyDir: join(reposBase, m.projectKey), files: host._folderFilesFor(m.projectKey), replay, onWarn: (w) => folderWarns.push(w) });
          host.workDirs.set(m.projectKey, rec.copyDir);
          host._setFolderRecord(m.projectKey, rec);
        } catch (err) {
          setupFailures.push(err);
        }
        return;
      }
      try {
        const checkoutHead = host.checkpointRefs[m.projectKey] || null;
        const pending = replay ? host._pendingStart(m.projectKey) : null;
        const named = !!pending;
        const resolved = host.isWorkspace
          ? await host._resolveMemberBranches(m, { replay, named })
          : await host._resolveSingleBranches({ replay, named });
        const source = (pending && pending.source) || resolved.source;
        // Why: Derived again on a resume, the name can be another one: even a person's own branch.
        const featureRaw = (pending && pending.plannedFeature) || resolved.featureRaw;
        const { fellBack = false } = resolved;
        if (!host.isWorkspace && !(await validSource(resolve(m.projectDir), source))) {
          await host._ensureLocalSource(m, source, { replay });
        }
        host._checkAbort();
        if (host.syncOpts.memberFor(m.projectKey).enabled && !replay
            && sanitizeBranchName(featureRaw) === sanitizeBranchName(source)) {
          throw markTerminal(new Error(`featureBranch and sourceBranch both resolve to "${sanitizeBranchName(source)}"; they must differ`));
        }
        const synced = await host._syncMemberBase(m, source, { replay, fellBack, sameAsSource });
        // Why: A member's fallback branch must be refused: the run would land its work on a branch nobody named.
        if (sameAsSource && (fellBack || !isSafeBranchName(source)
            || !(await localBranches(resolve(m.projectDir))).includes(source))) {
          throw markTerminal(new Error(fellBack
            ? `Run on the source branch: ${m.projectName || m.projectKey} has no branch "${(m.branch && m.branch.source) || host.branchOpts.source}" to commit onto`
            : `Run on the source branch needs a local branch to commit onto; "${source}" is not one (a tag, a commit, a missing branch, or a name with characters worca will not fast-forward)`));
        }
        const startRef = synced.startRef || (pending && pending.startRef) || null;
        if (startRef && sanitizeBranchName(featureRaw) === sanitizeBranchName(source)) {
          throw markTerminal(new Error(`featureBranch and sourceBranch both resolve to "${sanitizeBranchName(source)}"; they must differ`));
        }
        const willReuse = pending && typeof pending.reuse === 'boolean'
            && pending.plannedFeature === sanitizeBranchName(featureRaw)
          ? pending.reuse
          : (await localBranches(resolve(m.projectDir))).includes(sanitizeBranchName(featureRaw));
        const moved = synced.record && ['fast-forwarded', 'remote-start', 'created'].includes(synced.record.result)
          ? synced.record.to : (host._createdSources.get(m.projectKey) || null);
        const baseMoved = !willReuse && (!!moved || !!(pending && pending.baseMoved));
        if (baseMoved && moved && host.checkpointRefs[m.projectKey] !== moved) host.checkpointRefs[m.projectKey] = moved;
        const syncRecord = synced.record || (pending && pending.sync) || null;
        const reuseBase = willReuse ? await host._reusedBranchBase(m, source, featureRaw, pending, syncRecord) : null;
        if (reuseBase && host.checkpointRefs[m.projectKey] !== reuseBase.sha) host.checkpointRefs[m.projectKey] = reuseBase.sha;
        const mergeInRef = willReuse ? (pending?.mergeIn?.ref || host.branchOpts.mergeIn?.ref || null) : null;
        const mergeIn = mergeInRef
          ? { ref: mergeInRef, at: pending?.mergeIn?.at ?? await commitOf(resolve(m.projectDir), mergeInRef) }
          : null;
        // Why: Archive deletes the branch a record calls `feature`: here that could be a person's.
        host.state.branches[m.projectKey] = { source, plannedFeature: sanitizeBranchName(featureRaw), reuse: willReuse,
          ...(startRef ? { startRef } : {}),
          ...(baseMoved ? { baseMoved: true } : {}),
          ...(reuseBase ? { diffBase: reuseBase.sha, diffBaseFrom: reuseBase.against } : {}),
          ...(syncRecord ? { sync: syncRecord } : {}),
          ...(mergeIn ? { mergeIn } : {}),
          ...(sameAsSource ? { sameAsSource: true } : {}) };
        host._checkAbort();
        const tryGitEnv_ = host._tryGitEnv();
        const info = await createWorktree({
          projectDir: resolve(m.projectDir),
          pipelineId: host.pipeline.id,
          ...(tryGitEnv_ ? { gitEnv: tryGitEnv_ } : {}),
          ...(detached ? { baseDir: reposBase, checkoutName: m.projectKey } : {}),
          sourceBranch: startRef || source,
          featureBranch: featureRaw,
          signal: host.abort.signal,
        });
        // Why: Listed before anything below can throw: the teardown removes only checkouts it finds here.
        host.workDirs.set(m.projectKey, info.worktreeDir);
        host.branchInfos.set(m.projectKey, info);
        const freshStart = !willReuse;
        const baseSha = freshStart ? await worktreeHead(info.worktreeDir) : null;
        // Why: The reused branch can vanish during a pause: the recorded fork point is then not its start.
        const recreated = !freshStart && !info.reusedExisting;
        // Why: With no common commit only the tip will do: else upstream commits read as this run's changes.
        const diffBase = freshStart ? baseSha
          : recreated ? await worktreeHead(info.worktreeDir)
          : (reuseBase?.sha || await worktreeHead(info.worktreeDir));
        if (diffBase && host.checkpointRefs[m.projectKey] !== diffBase) host.checkpointRefs[m.projectKey] = diffBase;
        const keptStart = startRef && freshStart ? startRef : null;
        const startHead = baseSha || await worktreeHead(info.worktreeDir);
        const baseRefs = await host._baseRefsNow(m.projectKey, resolve(m.projectDir), { source, sync: syncRecord, mergeIn });
        host.state.branches[m.projectKey] = { source, feature: info.branch,
                                              worktreeDir: info.worktreeDir,
                                              reusedExisting: info.reusedExisting,
                                              ...(baseSha ? { baseSha } : {}),
                                              ...(startHead ? { startHead } : {}),
                                              ...(Object.keys(baseRefs).length ? { baseRefs } : {}),
                                              ...(!freshStart && diffBase ? { diffBase, diffBaseFrom: recreated ? null : (reuseBase?.against || null) } : {}),
                                              ...(keptStart ? { startRef: keptStart } : {}),
                                              ...(syncRecord ? { sync: syncRecord } : {}),
                                              ...(host.branchOpts.resolves ? { resolves: host.branchOpts.resolves } : {}),
                                              ...(host.branchOpts.roundOf ? { roundOf: host.branchOpts.roundOf } : {}),
                                              ...(mergeIn ? { mergeIn } : {}),
                                              ...(sameAsSource ? { sameAsSource: true } : {}),
                                              ...await mountLinksOf(info.worktreeDir, resolve(m.projectDir)) };
        const short = (s) => String(s).slice(0, 10);
        if ((freshStart || recreated) && diffBase && (baseMoved || (checkoutHead && diffBase !== checkoutHead))) {
          const startAt = host.state.branches[m.projectKey]?.diffBase || diffBase;
          await appendAudit(host.pipeline.dir, `Diff base for \`${m.projectKey}\` moved to the run's start \`${short(startAt)}\`.`);
        } else if (!freshStart && !recreated && diffBase) {
          await appendAudit(host.pipeline.dir, reuseBase
            ? `Diff base for \`${m.projectKey}\` is \`${short(diffBase)}\`, where \`${info.branch}\` forks from \`${reuseBase.against}\` (reused branch).`
            : `Diff base for \`${m.projectKey}\` is the reused branch's tip \`${short(diffBase)}\` (no common commit with \`${source}\`).`);
        }
        const reuseNote = info.reusedExisting ? ' (resumed existing branch)' : '';
        await appendAudit(host.pipeline.dir,
          `Worktree \`${m.projectKey}\`: \`${info.branch}\` (off \`${keptStart ? `${source} @ ${keptStart.slice(0, 10)}` : source}\`)${reuseNote} at \`${info.worktreeDir}\`.`,
        );
        if (!host.claude.mock) {
          const seed = await seedNodeModules({ projectDir: resolve(m.projectDir), worktreeDir: info.worktreeDir });
          if (seed.seeded) await appendAudit(host.pipeline.dir, `Dependencies \`${m.projectKey}\`: cloned the project's node_modules into the checkout (${(seed.ms / 1000).toFixed(1)} s).`);
          else host._log('worktree', 'debug', `node_modules not cloned for ${m.projectKey}: ${seed.reason}`);
        }
      } catch (err) {
        setupFailures.push(setupError(host, [m], err, replay));
      }
    });
  } finally {
    host._closeSyncStage();
  }
  host._mirrorPrimaryCheckpoint();
  const primaryKey = host.members[0]?.projectKey;
  if (!host.isWorkspace && primaryKey && host.state.branches[primaryKey]) {
    host.state.branch = { ...host.state.branches[primaryKey], runRootMode: host.runRootMode };
  }
  if (setupFailures.length) {
    host.state.branch = { ...host.state.branch, ...toldAtStart(host) };
    for (const w of folderWarns) await host._recordRunWarning(w);
    const first = setupFailures.find((e) => isTerminal(e)) || setupFailures[0];
    throw first instanceof Error ? first : new Error(String(first));
  }

  const primary = host.members[0];
  host.workDir = host.workDirs.get(primary.projectKey);
  host.branchInfo = host.branchInfos.get(primary.projectKey);
  host.runCwd = (detached && host.isWorkspace)
    ? host.runRoot
    : host.workDirs.get(primary.projectKey);
  if (!host.isWorkspace) {
    host.state.branch = { ...host.state.branches[primary.projectKey], runRootMode: host.runRootMode };
  } else {
    host.state.branch = host._primaryMirror(host.state.branches[primary.projectKey]);
  }
  if (detached) await writeRunManifest(host.runRoot, {
    pipelineId: host.pipeline.id,
    runRootMode: host.runRootMode,
    isWorkspace: host.isWorkspace,
    members: host.members.map((m) => (host._memberWorkMode(m.projectKey) === 'folder'
      ? { projectKey: m.projectKey, projectName: m.projectName, projectDir: resolve(m.projectDir), copyDir: host.workDirs.get(m.projectKey), workMode: 'folder' }
      : {
        projectKey: m.projectKey, projectName: m.projectName,
        projectDir: resolve(m.projectDir),
        worktreeDir: host.workDirs.get(m.projectKey),
      })),
  });
  if (detached) await writeReadinessSnapshot({
    runRoot: host.runRoot, projectDir: primary.projectDir,
    projectKey: primary.projectKey, engine: host.claude.engine,
    folder: host._memberWorkMode(primary.projectKey) === 'folder',
  });
  for (const w of folderWarns) await host._recordRunWarning(w);
  await host._persist();
  host._emit('state', host.getState());
}

export async function resolveMemberBranches(host, m, { replay = false, named = replay } = {}) {
  const dir = resolve(m.projectDir);
  const told = (m.branch && m.branch.source) || host.branchOpts.source || null;
  if (told && !(await validSource(dir, told))) await host._ensureLocalSource(m, told, { replay });
  const toldOk = !!told && (await validSource(dir, told));
  const source = toldOk ? told : await resolveDefaultBranch(dir);
  const fellBack = !!told && !toldOk;
  const feature = host.branchOpts.sameAsSource ? null
    : ((m.branch && m.branch.feature) || host.branchOpts.feature || null);
  const nameArgs = {
    prompt: host.pipeline.promptText,
    title: `${host.opts.title || ''} ${m.projectName}`.trim() || null,
    pipelineId: host.pipeline.id,
  };
  const legacy = host.branchOpts.legacy === true;
  let featureRaw = feature
    ? sanitizeBranchName(`${feature}-${slugify(m.projectName)}`)
    : legacy ? suggestBranchName(nameArgs)
      : deriveBranchName({ ...nameArgs, ticket: host.opts.source?.taskId || '', projectDir: m.projectDir });
  if (!feature && !legacy && !named && flagEnabled('smartRunNaming')) {
    featureRaw = await uniqueBranch(dir, featureRaw, host.pipeline.id, localBranches);
  }
  return { source, featureRaw, fellBack };
}

export async function ensureGitCheckpointFor(host, dir) {
  const projReal = await realpath(dir).catch(() => resolve(dir));
  const ask = twice(async (...args) => {
    const r = await host._git(args, { cwd: dir });
    host._checkAbort();
    if (!gaveNoAnswer(r)) return r;
    throw noAnswerError(r, dir);
  });
  const top = await ask('rev-parse', '--show-toplevel');
  let topReal = null;
  if (top.ok && top.stdout.trim()) {
    topReal = await realpath(top.stdout.trim()).catch(() => top.stdout.trim());
  }
  const isOwnRepo = topReal === projReal;
  if (host._isWorkspaceScan()) {
    const why = !isOwnRepo ? 'is not its own git repository'
      : (await ask('rev-parse', '--verify', '-q', 'HEAD')).ok ? null : 'has no commit';
    if (why) throw new Error(`read-only workspace scan: ${dir} ${why}`);
  }
  if (!isOwnRepo) {
    const enc = topReal ? { repoRoot: topReal, partOf: getProjectByFolder(topReal)?.name ?? null }
      : enclosingRepoOf(dir, { gitOn: false });
    if (enc) {
      const err = markTerminal(new Error(nestedInRepoMessage(dir, enc)));
      err.code = 'NESTED_IN_REPO';
      throw err;
    }
    const ours = !existsSync(join(dir, '.git'));
    await host._git(['init'], { cwd: dir });
    if (ours) {
      await host._git(['config', 'user.email', 'orchestrator@local'], { cwd: dir });
      await host._git(['config', 'user.name', 'orchestrator'], { cwd: dir });
    }
  } else {
    const made = worcaNestedRepoOf(dir);
    if (made) {
      const hint = worcaNestedRepoHint(dir, made);
      host._log('git', 'warn', hint);
      if (host.pipeline) await appendAudit(host.pipeline.dir, `Warning: ${hint}`);
    }
  }
  const head = await ask('rev-parse', 'HEAD');
  if (!head.ok) {
    await host._gitIndexWrite(['add', '-A'], { cwd: dir });
    const commit = await host._git([
      '-c',
      'user.email=orchestrator@local',
      '-c',
      'user.name=orchestrator',
      'commit',
      '--allow-empty',
      '-m',
      'orchestrator: initial checkpoint',
    ], { cwd: dir });
    if (!commit.ok) {
      host._log('git', 'warn', `initial commit failed: ${commit.stderr.trim()}`, errStreamAttr(commit.stderr));
    }
  }
  const ref = await ask('rev-parse', 'HEAD');
  return ref.ok ? ref.stdout.trim() : null;
}

export function mirrorPrimaryCheckpoint(host) {
  const primaryKey = host.members?.[0]?.projectKey;
  if (primaryKey && host.checkpointRefs[primaryKey]) host.checkpointRef = host.checkpointRefs[primaryKey];
  host.state.checkpointRef = host.checkpointRef;
  host.state.checkpointRefs = { ...host.checkpointRefs };
}

export async function ensureGitCheckpoint(host, { replay = false } = {}) {
  if (host.workMode !== 'git') return;
  host.checkpointRef = await host._ensureGitCheckpointFor(host.projectDir).catch((err) => { throw setupError(host, host.members, err, replay); });
  const onlyKey = host.members[0]?.projectKey;
  if (onlyKey) host.checkpointRefs[onlyKey] = host.checkpointRef;
  host._mirrorPrimaryCheckpoint();
  if (host.checkpointRef) {
    await appendAudit(
      host.pipeline.dir,
      `Git checkpoint at \`${host.checkpointRef.slice(0, 10)}\`.`,
    );
  } else {
    host._log('git', 'warn', 'No git checkpoint ref could be established (continuing).');
  }
}

export async function ensureGitCheckpointAll(host, { replay = false } = {}) {
  for (const m of host.members) {
    if (host._memberWorkMode(m.projectKey) !== 'git') continue;
    const ref = await host._ensureGitCheckpointFor(resolve(m.projectDir)).catch((err) => { throw setupError(host, host.members, err, replay); });
    host.checkpointRefs[m.projectKey] = ref;
    if (ref) {
      await appendAudit(
        host.pipeline.dir,
        `Git checkpoint for \`${m.projectKey}\` at \`${ref.slice(0, 10)}\`.`,
      );
    } else {
      host._log('git', 'warn', `No git checkpoint ref for ${m.projectKey} (continuing).`);
    }
  }
  host.checkpointRef = undefined;
  host._mirrorPrimaryCheckpoint();
  await host._persist();
}

const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v));
const orNull = (o) => (Object.keys(o).length ? o : null);

function toldAtStart(host) {
  const { roundOf, resolves, ...told } = host.branchOpts || {};
  const pair = (b) => ({ source: b?.source || null, feature: b?.feature || null });
  const own = host.members.filter((m) => m.branch && (pair(m.branch).source !== pair(told).source || pair(m.branch).feature !== pair(told).feature));
  return compact({ resolves, roundOf, start: orNull(compact({ ...told, members: orNull(Object.fromEntries(own.map((m) => [m.projectKey, pair(m.branch)]))) })) });
}

export function earlyBranch(host) {
  const { feature } = host.branchOpts || {};
  return orNull({ ...toldAtStart(host), ...(feature ? { plannedFeature: sanitizeBranchName(feature) } : {}) });
}

function restoreBranchOpts(host) {
  const { start, roundOf, resolves } = host.state.branch || {};
  const { members = {}, ...told } = start || {};
  host.branchOpts = { ...host.branchOpts, ...told, ...(roundOf ? { roundOf } : {}), ...(resolves ? { resolves } : {}) };
  for (const m of host.members) if (Object.hasOwn(members, m.projectKey)) m.branch = members[m.projectKey];
}

export function pendingStart(host, key) {
  const b = (host.state.branches && host.state.branches[key]) || (!host.isWorkspace ? host.state.branch : null);
  return b && typeof b === 'object' && !b.worktreeDir && b.source ? b : null;
}

// Why: A resume does not know the sync remote: worked out again, the base would come from origin.
export async function reuseBaseOfMember(host, m, source, featureRaw, pending = null, syncRecord = null) {
  if (pending && pending.diffBase && pending.plannedFeature === sanitizeBranchName(featureRaw)) {
    return { sha: pending.diffBase, against: pending.diffBaseFrom || source };
  }
  return reusedBranchBase(resolve(m.projectDir), {
    feature: sanitizeBranchName(featureRaw), source,
    remote: syncRecord?.remote || host.syncOpts.memberFor(m.projectKey).remote,
  });
}

export async function ensureLocalSource(host, m, name, { replay = false } = {}) {
  if (!name || !isSafeBranchName(name) || host._isWorkspaceScan() || host.memoryScope) return;
  host._checkAbort();
  const cfg = host.syncOpts.memberFor(m.projectKey);
  const remote = cfg.remote;
  const dir = resolve(m.projectDir);
  const { signal } = host.abort;
  let c = await ensureLocalBranch(dir, { base: name, remote, signal });
  if (!c.ok && (c.kind === 'missing' || c.uncompared) && cfg.enabled && !replay) {
    host._checkAbort();
    await fetchRemote(dir, { remote, maxAgeMs: 0, timeoutMs: INTERACTIVE_TIMEOUT_MS, signal });
    host._checkAbort();
    c = await ensureLocalBranch(dir, { base: name, remote, signal });
  }
  if (c.uncompared) throw unsaid(c.error);
  if (!(c.ok && c.created)) return;
  host._createdSources.set(m.projectKey, c.to);
  host._log('sync', 'info', `${m.projectKey}: created local ${name} tracking ${remote}/${name}`);
  await appendAudit(host.pipeline.dir, `Created local \`${name}\` in \`${m.projectKey}\` from \`${remote}/${name}\` (\`${String(c.to).slice(0, 10)}\`).`);
}

export async function syncMemberBase(host, m, source, { replay = false, fellBack = false, sameAsSource = false } = {}) {
  const cfg = host.syncOpts.memberFor(m.projectKey);
  if (!syncsBase(host, m, replay)) return {};
  const attr = { nodeId: 'sync', executionId: SYNC_EXECUTION_ID };
  const prefix = host.isWorkspace ? `${m.projectKey}: ` : '';
  if (fellBack || !isSafeBranchName(source)) {
    host._log('sync', 'info', `${prefix}not syncing ${JSON.stringify(String(source))}: ${fellBack ? 'the named source branch does not exist, so this is a fallback' : 'not a plain branch name'}`, attr);
    return {};
  }
  const mdir = resolve(m.projectDir);
  if (!(await localBranches(mdir)).includes(source) && (await validSource(mdir, source))) {
    host._log('sync', 'info', `${prefix}not syncing ${JSON.stringify(String(source))}: a tag or commit, not a branch`, attr);
    return {};
  }
  host._checkAbort();
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  if (host._syncing === 0) host._stageBeforeSync = host.state.setupStage || null;
  host._syncing += 1;
  host._setupStage('Syncing the base branch');
  let r;
  try {
    await (await import('./checkout.mjs')).forgetDeletedCheckouts({ projectDir: mdir, branch: source });
    r = await syncBaseForRun(mdir, {
      base: source, remote: cfg.remote, timeoutMs: host.syncOpts.timeoutMs, onDiverged: cfg.onDiverged, signal: host.abort.signal });
  } finally {
    host._syncing -= 1;
    if (host._syncing === 0) host._setupStage(host._stageBeforeSync);
  }
  if (r.result === 'skipped' && (r.reason === 'no-remote' || r.reason === 'bad-remote')) return {};
  const quiet = r.result === 'skipped' || r.result === 'up-to-date' || r.result === 'no-upstream';
  if (!quiet) host._openSyncStage(startedAtMs);
  if (r.result === 'diverged') host._syncStageFailed = true;
  for (const line of r.log) host._log('sync', ['fetch-failed', 'diverged'].includes(r.result) || r.reason === 'uncompared' ? 'warn' : 'info', `${prefix}${line}`, attr);
  const record = {
    result: r.result, ...(r.reason ? { reason: r.reason } : {}), remote: cfg.remote,
    from: r.from || null, to: r.to || null, remoteSha: r.remoteSha || null,
    commits: r.commits || 0, ahead: r.ahead || 0, behind: r.behind || 0,
    stale: !!r.stale, fetchedAt: r.fetch?.fetchedAt || null, ...(r.fetch && !r.fetch.ok ? { fetchError: r.fetch.kind } : {}),
    policy: cfg.onDiverged, policySource: cfg.policySource,
    startedAt, endedAt: new Date().toISOString(), log: r.log.slice(0, 20),
  };
  await appendAudit(host.pipeline.dir, `Sync \`${m.projectKey}\`: ${source} ${r.result}${r.reason ? ` (${r.reason})` : ''}` +
    `${r.commits ? `, ${r.commits} commit(s)` : ''}${r.to ? ` → \`${String(r.to).slice(0, 10)}\`` : ''}` +
    ` (onDiverged ${cfg.onDiverged}, from ${cfg.policySource}).`);
  if (sameAsSource && (r.result === 'diverged' || r.startRef)) {
    host._syncStageFailed = true;
    const why = r.reason || r.result;
    host.state.branches[m.projectKey] = { source, sync: record, sameAsSource: true };
    const fix = why === 'dirty' ? `commit or stash the uncommitted changes in ${mdir}`
      : why === 'diverged' ? `${source} has local commits ${cfg.remote}/${source} lacks: push or reconcile them`
      : why === 'in-use' ? `${source} is checked out in another worktree: switch that worktree to another branch`
      : 'see the Sync log';
    throw markTerminal(new Error(`Sync: could not fast-forward ${source} to ${cfg.remote}/${source} (${why}). ` +
      `A run on the source branch must start from an up-to-date ${source}; ${fix}, then start again.`));
  }
  if (r.result === 'diverged') {
    host.state.branches[m.projectKey] = { source, sync: record };
    throw markTerminal(new Error(`Sync: ${source} has diverged from ${cfg.remote}/${source} (${r.ahead} ahead, ${r.behind} behind). ` +
      'Worca never merges or resets a shared checkout; start again and choose "Start from origin", or set sync.onDiverged to "origin".'));
  }
  if (!host.isWorkspace) host._closeSyncStage();
  return { ...(r.startRef ? { startRef: r.startRef } : {}), record };
}
